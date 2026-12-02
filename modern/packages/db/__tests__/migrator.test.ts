/**
 * migrator.test.ts — R24 P1.D-i §A
 *
 * Tests para el runner de migraciones con checksum.
 *
 * Capa 1 (unit, sin PG): puras —
 *   - sha256Hex determinismo y formato (64 hex chars).
 *   - verifyChecksums: detecta mismatch, archivo faltante, pre-040 NULL silencioso.
 *
 * Capa 2 (integration, REQUIRE_PG=1): contra Postgres real —
 *   - Aplicar 040 calcula checksum sha256 y persiste en _migrations.
 *   - Re-aplicar es idempotente (skip, no duplica).
 *   - Verifica mensaje WARNING cuando se simula drift.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Pool as PgPool } from 'pg';
import { sha256Hex, verifyChecksums, applyMigration } from '../src/migrate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG = join(__dirname, '..', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

// ---------- Capa 1: unit ----------

describe('R24 A - sha256Hex (unit)', () => {
  it('produce hex string de 64 caracteres', () => {
    const h = sha256Hex('ALTER TABLE _migrations ADD COLUMN checksum TEXT NULL;');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('es determinista para el mismo input', () => {
    const h1 = sha256Hex('hello world');
    const h2 = sha256Hex('hello world');
    expect(h1).toBe(h2);
  });

  it('produce hashes distintos ante cambios minimos', () => {
    const h1 = sha256Hex('hello world');
    const h2 = sha256Hex('hello world\n');
    expect(h1).not.toBe(h2);
  });
});

describe('R24 A - verifyChecksums (unit)', () => {
  it('skipea migraciones pre-040 con checksum NULL (sin warning)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const applied = new Map<string, string | null>([
      ['001_init.sql', null],
      ['002_add_x.sql', null],
    ]);
    const disk = new Map<string, string>([
      ['001_init.sql', 'contenido A'],
      ['002_add_x.sql', 'contenido B'],
    ]);
    const { warnings } = verifyChecksums(applied, disk);
    expect(warnings).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('silencio ante match perfecto', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const content = 'ALTER TABLE foo ADD COLUMN bar TEXT;';
    const checksum = sha256Hex(content);
    const applied = new Map<string, string | null>([['040_x.sql', checksum]]);
    const disk = new Map<string, string>([['040_x.sql', content]]);
    const { warnings } = verifyChecksums(applied, disk);
    expect(warnings).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('WARNING ante mismatch (contenido cambio post-apply)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const originalContent = 'original SQL';
    const originalChecksum = sha256Hex(originalContent);
    const modifiedContent = 'modified SQL';
    const applied = new Map<string, string | null>([['040_x.sql', originalChecksum]]);
    const disk = new Map<string, string>([['040_x.sql', modifiedContent]]);
    const { warnings } = verifyChecksums(applied, disk);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('CHECKSUM MISMATCH');
    expect(warnings[0]).toContain('040_x.sql');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('WARNING ante archivo faltante en disco', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const applied = new Map<string, string | null>([
      ['040_x.sql', sha256Hex('contenido')],
    ]);
    const disk = new Map<string, string>();
    const { warnings } = verifyChecksums(applied, disk);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('NO EXISTE en disco');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('migracion 040 existe en el directorio de migraciones', () => {
    const files = readdirSync(MIG).filter((f) => f.endsWith('.sql'));
    expect(files).toContain('040_migrations_checksum.sql');
  });

  it('migracion 040 agrega columna checksum a _migrations', () => {
    const content = readFileSync(join(MIG, '040_migrations_checksum.sql'), 'utf8');
    expect(content).toMatch(/ALTER TABLE _migrations/);
    expect(content).toMatch(/ADD COLUMN IF NOT EXISTS checksum/);
    expect(content).toMatch(/TEXT/);
  });
});

// ---------- Capa 2: integration ----------

const d = REQUIRE_PG ? describe : describe.skip;

d('R24 A - migrator integration (PG)', () => {
  let pool: PgPool;

  beforeAll(async () => {
    const { Pool } = await import('pg');
    pool = new Pool({
      host: process.env.POSTGRES_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
      user: process.env.POSTGRES_USER ?? 'postgres',
      password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      const sql = readFileSync(join(MIG, f), 'utf8');
      try {
        await pool.query(sql);
        const numericPrefix = /^(\d{3})_/.exec(f)?.[1];
        const useChecksum = numericPrefix !== undefined && Number(numericPrefix) >= 40;
        const checksum = useChecksum ? sha256Hex(sql) : null;
        await pool.query(
          `INSERT INTO _migrations(name, checksum) VALUES ($1, $2)
             ON CONFLICT (name) DO NOTHING`,
          [f, checksum],
        );
      } catch (err) {
        console.warn(`[test] migracion ${f} fallo (posiblemente ya aplicada):`, err);
      }
    }
  }, 120_000);

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('_migrations tiene columna checksum (post-040)', async () => {
    const { rows } = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_name = '_migrations' AND column_name = 'checksum'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].is_nullable).toBe('YES');
  });

  it('migracion 040 registrada con checksum NO NULL', async () => {
    const { rows } = await pool.query<{ checksum: string | null }>(
      `SELECT checksum FROM _migrations WHERE name = '040_migrations_checksum.sql'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].checksum).not.toBeNull();
    expect(rows[0].checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('applyMigration es idempotente (ON CONFLICT DO UPDATE)', async () => {
    const ficticia = 'X_TEST_R24_IDEMPOTENT.sql';
    const sqlA = `CREATE TABLE IF NOT EXISTS _r24_test_idempotent (id INT);`;
    await applyMigration(pool, ficticia, sqlA);
    const checksumA = sha256Hex(sqlA);

    await applyMigration(pool, ficticia, sqlA);

    const { rows } = await pool.query<{ checksum: string | null; count: string }>(
      `SELECT checksum, (SELECT COUNT(*)::text FROM _migrations WHERE name = $1) AS count
         FROM _migrations WHERE name = $1`,
      [ficticia],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe('1');
    expect(rows[0].checksum).toBe(checksumA);

    await pool.query(`DELETE FROM _migrations WHERE name = $1`, [ficticia]);
    await pool.query(`DROP TABLE IF EXISTS _r24_test_idempotent`);
  });

  it('checksum coincide con sha256 del contenido actual del archivo', async () => {
    const diskContent = readFileSync(
      join(MIG, '040_migrations_checksum.sql'),
      'utf8',
    );
    const diskChecksum = sha256Hex(diskContent);
    const { rows } = await pool.query<{ checksum: string | null }>(
      `SELECT checksum FROM _migrations WHERE name = '040_migrations_checksum.sql'`,
    );
    expect(rows[0].checksum).toBe(diskChecksum);
  });
});
