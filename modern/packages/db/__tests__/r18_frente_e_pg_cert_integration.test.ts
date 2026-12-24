/**
 * R18 Frente E — Integration tests PG REAL contra Postgres embebido.
 *
 * Gated por REQUIRE_PG=1 (patrón alineado con r17_frente_a_integration.test.ts).
 *
 * Objetivos R18 §5 (certificación REAL, no sólo static text):
 *   - PK + FK + UNIQUE declarados Y ejecutando (rechazo en runtime).
 *   - CHECK + NOT NULL ejecutan (INSERTs inválidos son rechazados).
 *   - Integridad geográfica: trigger assert_geo_coherence previene
 *     provincia_codigo ≠ localidad.provincia_codigo.
 *   - Integridad catálogo: trigger assert_catalogo_coherence previene
 *     subfamilia.familia_codigo ≠ producto.familia_codigo.
 *   - Depósitos FK: INSERT pedido_lineas con deposito_codigo='99'
 *     no existente → reject.
 *   - Concurrencia: 2 writers paralelos a
 *     notifications(target_uid, idempotency_key) → 1 insert, 1 conflict.
 *   - Precisión monetaria: NUMERIC(14,2) rechaza > 14 dígitos.
 *   - Frescura: prevent_stale_sync_overwrite rechaza UPDATE con
 *     source_updated_at older.
 *
 * NOTA (R17 §4 PR-021): "Referencias SKU" NO es un FK duro contra
 * productos.sku en pedido_lineas (decisión preservar auditoría de
 * líneas legacy que pueden apuntar a SKUs retirados). El test verifica
 * la condición esperada documentando la decisión: INSERT con SKU
 * inexistente SIEMPRE se acepta físicamente; la validación es
 * aplicación. Si el equipo decide endurecer en R19+, actualizar aquí.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool as PgPool } from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIG = join(__dirname, '..', 'migrations');
const REQUIRE_PG = process.env.REQUIRE_PG === '1';

// Si REQUIRE_PG no está, usamos describe.skip() para no cargar `pg`.
const d = REQUIRE_PG ? describe : describe.skip;

d('R18 Frente E — Certification PG REAL', () => {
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
    // Baseline: el runner CI debe haber corrido `pnpm migrate` antes
    // (patrón alineado con R17 Frente A). Validamos existencia mínima.
    const { rows: pre } = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='clientes'",
    );
    if (pre[0].n === 0) {
      // Fresh DB: aplicamos sólo si R17 Frente A todavía no corrió su
      // beforeAll. Si corrió, el schema ya está.
      const files = readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
      for (const f of files) {
        const sql = readFileSync(join(MIG, f), 'utf8');
        await pool.query(sql);
      }
    }
    // Utilizamos un vendedor sentinel compartido para los tests que
    // necesitan una referencia FK estable.
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ('V-R17-TEST','V R17 Test') ON CONFLICT DO NOTHING`,
    );
  }, 60_000);

  afterAll(async () => {
    if (pool) await pool.end();
  });

  // --------------------------------------------------------------
  // CATEGORÍA 1 — PK + FK + UNIQUE (inventario + ejecución runtime)
  // --------------------------------------------------------------

  it('PK: toda tabla pública con PK declarada (inventario)', async () => {
    const { rows } = await pool.query<{ table_name: string; constraint_name: string }>(
      `SELECT c.table_name, c.constraint_name
       FROM information_schema.table_constraints c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.constraint_schema = 'public'
         AND c.constraint_type = 'PRIMARY KEY'
         AND t.table_type = 'BASE TABLE'
       ORDER BY c.table_name`,
    );
    // Esperamos >= 30 tablas-con-PK; variación por catalogs, _migrations.
    expect(rows.length).toBeGreaterThanOrEqual(30);
    // Tablas core deben tener PK:
    const names = new Set(rows.map((r) => r.table_name));
    for (const t of [
      'clientes',
      'vendedores',
      'productos',
      'pedidos',
      'pedido_lineas',
      'provincias',
      'localidades',
      'depositos',
      'familias',
      'subfamilias',
      'notifications',
      'target_altas_items',
      'factura_referencias',
    ]) {
      expect(names.has(t), `tabla ${t} sin PK`).toBe(true);
    }
  });

  it('FK: inventario >= 40 foreign keys en schema public', async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
       FROM information_schema.table_constraints
       WHERE constraint_schema = 'public'
         AND constraint_type = 'FOREIGN KEY'`,
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(40);
  });

  it('FK runtime: pedidos.cliente_id → clientes(id) RESTRICT rechaza huérfano', async () => {
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ('V-R18-FK-ORPH','V FK orph') ON CONFLICT DO NOTHING`,
    );
    await expect(
      pool.query(
        `INSERT INTO pedidos (cliente_id, vendedor_id)
         VALUES ('CLI-NO-EXISTE-R18E', 'V-R18-FK-ORPH')`,
      ),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('UNIQUE runtime: provincias(codigo) PK rechaza duplicado', async () => {
    await expect(
      pool.query(
        `INSERT INTO provincias (codigo, nombre, pais_iso) VALUES ('AR-C', 'dup CABA', 'AR')`,
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it('UNIQUE runtime: localidades(provincia_codigo, nombre) rechaza duplicado', async () => {
    await expect(
      pool.query(
        `INSERT INTO localidades (provincia_codigo, nombre) VALUES ('AR-X', 'Córdoba')`,
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  // --------------------------------------------------------------
  // CATEGORÍA 2 — CHECK + NOT NULL
  // --------------------------------------------------------------

  it('CHECK: provincias.codigo rechaza char_length 1', async () => {
    await expect(
      pool.query(
        `INSERT INTO provincias (codigo, nombre, pais_iso) VALUES ('X', 'too short', 'AR')`,
      ),
    ).rejects.toThrow(/check|violates/i);
  });

  it('CHECK: productos.precio_lista NUMERIC(14,2) rechaza > 14 dígitos', async () => {
    // Primero INSERT válido para asegurar schema es writable.
    await pool.query(
      `INSERT INTO productos (sku, nombre, marca, precio_lista, moneda, activo)
       VALUES ('SKU-R18-E-PREC-OK','P R18 ok','SHIMANO', 123456789012.34, 'ARS', TRUE)
       ON CONFLICT (sku) DO NOTHING`,
    );
    // Overflow: 14+ dígitos enteros → 15 dígitos
    await expect(
      pool.query(
        `INSERT INTO productos (sku, nombre, marca, precio_lista, moneda, activo)
         VALUES ('SKU-R18-E-PREC-BAD','P R18 bad','SHIMANO', 1234567890123456.00, 'ARS', TRUE)`,
      ),
    ).rejects.toThrow(/numeric field overflow|out of range|precision/i);
  });

  it('NOT NULL: pedidos.cliente_id NOT NULL rechaza NULL', async () => {
    await expect(
      pool.query(
        `INSERT INTO pedidos (cliente_id, vendedor_id)
         VALUES (NULL, 'V-R18-FK-ORPH')`,
      ),
    ).rejects.toThrow(/null|violates/i);
  });

  it('CHECK enum familias.marca rechaza valor no permitido', async () => {
    await expect(
      pool.query(
        `INSERT INTO familias (codigo, nombre, marca) VALUES ('FAM-R18-X','x','NOTENUM')`,
      ),
    ).rejects.toThrow(/check|violates/i);
  });

  // --------------------------------------------------------------
  // CATEGORÍA 3 — Triggers de integridad
  // --------------------------------------------------------------

  it('TRIGGER assert_geo_coherence previene provincia ≠ localidad.provincia', async () => {
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ('V-R18-GEO','V R18 geo') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO clientes (id, razon_social) VALUES ('CLI-R18-GEO','Cli R18 geo') ON CONFLICT DO NOTHING`,
    );
    const { rows: locRosario } = await pool.query<{ id: number }>(
      `SELECT id FROM localidades WHERE nombre='Rosario' AND provincia_codigo='AR-S' LIMIT 1`,
    );
    expect(locRosario.length).toBe(1);
    // Mismatch: provincia AR-B pero localidad Rosario (AR-S).
    await expect(
      pool.query(
        `UPDATE clientes SET provincia_codigo='AR-B', localidad_id=$1 WHERE id='CLI-R18-GEO'`,
        [locRosario[0].id],
      ),
    ).rejects.toThrow(/no coincide|check_violation/i);
  });

  it('TRIGGER assert_catalogo_coherence previene familia_codigo ≠ subfamilia.familia_codigo', async () => {
    // Setup: dos familias + 1 subfamilia bajo familia A.
    await pool.query(
      `INSERT INTO familias (codigo, nombre, marca) VALUES ('FAM-R18-A','Fam A','SHIMANO') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO familias (codigo, nombre, marca) VALUES ('FAM-R18-B','Fam B','SHIMANO') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO subfamilias (slug, nombre, familia_codigo)
       VALUES ('sfa-r18-a1','SubFam A1','FAM-R18-A') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO productos (sku, nombre, marca, precio_lista, moneda, activo)
       VALUES ('SKU-R18-CAT','P R18 cat','SHIMANO', 100.00, 'ARS', TRUE)
       ON CONFLICT (sku) DO NOTHING`,
    );
    // familia_codigo=B pero subfamilia bajo A → debe fallar.
    await expect(
      pool.query(
        `UPDATE productos SET familia_codigo='FAM-R18-B', subfamilia_slug='sfa-r18-a1' WHERE sku='SKU-R18-CAT'`,
      ),
    ).rejects.toThrow(/no coincide|check_violation/i);
  });

  it('FK depositos: INSERT pedido_lineas con deposito_codigo="99" inexistente → reject', async () => {
    // Setup cliente/vendedor/pedido válidos.
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ('V-R18-DEP','V R18 dep') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO clientes (id, razon_social) VALUES ('CLI-R18-DEP','Cli R18 dep') ON CONFLICT DO NOTHING`,
    );
    const { rows: ped } = await pool.query<{ id: string }>(
      `INSERT INTO pedidos (cliente_id, vendedor_id)
       VALUES ('CLI-R18-DEP','V-R18-DEP')
       RETURNING id`,
    );
    expect(ped.length).toBe(1);
    await expect(
      pool.query(
        `INSERT INTO pedido_lineas (pedido_id, sku, cantidad, precio_unitario, deposito_codigo, qty_open)
         VALUES ($1, 'SKU-X', 1, 100.00, '99', 1)`,
        [ped[0].id],
      ),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('Referencias SKU: pedido_lineas.sku NO tiene FK dura (R17 §4 decisión)', async () => {
    // Documentación ejecutable: INSERT con SKU inexistente es ACEPTADO a nivel
    // storage. La validación vive en capa aplicación (pedido-split.js legacy).
    // Si R19+ endurece el FK, actualizar este test + migración correspondiente.
    const { rows: ped } = await pool.query<{ id: string }>(
      `INSERT INTO pedidos (cliente_id, vendedor_id)
       VALUES ('CLI-R18-DEP','V-R18-DEP')
       RETURNING id`,
    );
    await expect(
      pool.query(
        `INSERT INTO pedido_lineas (pedido_id, sku, cantidad, precio_unitario, qty_open)
         VALUES ($1, 'SKU-INEXIST-R18', 1, 100.00, 1)`,
        [ped[0].id],
      ),
    ).resolves.toBeDefined();
    // Confirmar que la FK a productos.sku NO está declarada:
    const { rows: fks } = await pool.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE conrelid='pedido_lineas'::regclass AND contype='f'
         AND pg_get_constraintdef(oid) ILIKE '%REFERENCES productos%'`,
    );
    expect(fks.length).toBe(0);
  });

  // --------------------------------------------------------------
  // CATEGORÍA 4 — Concurrencia
  // --------------------------------------------------------------

  it('CONCURRENCIA: 2 writers paralelos a notifications(target,idempotency) → 1 ok, 1 conflict', async () => {
    const payload = {
      type: 'generic',
      channel: 'in_app',
      target_uid: 'U-R18-CONC',
      from_uid: 'U-FROM-R18',
      title: 'R18 concurrency test',
      idempotency_key: 'R18E-CONC-KEY-001',
    };
    const insert = (p: PgPool) =>
      p.query(
        `INSERT INTO notifications
          (idempotency_key, type, channel, target_uid, from_uid, title)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          payload.idempotency_key,
          payload.type,
          payload.channel,
          payload.target_uid,
          payload.from_uid,
          payload.title,
        ],
      );
    const results = await Promise.allSettled([insert(pool), insert(pool)]);
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const err = results.filter(
      (r) => r.status === 'rejected' &&
        /duplicate key|unique/i.test((r as PromiseRejectedResult).reason?.message ?? ''),
    ).length;
    expect(ok).toBe(1);
    expect(err).toBe(1);
  });

  // --------------------------------------------------------------
  // CATEGORÍA 5 — Frescura (sync)
  // --------------------------------------------------------------

  it('FRESCURA: prevent_stale_sync_overwrite ignora UPDATE con source_updated_at older', async () => {
    await pool.query(
      `INSERT INTO clientes (id, razon_social) VALUES ('CLI-R18-FRESH','Fresh R18') ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `UPDATE clientes SET source_updated_at='2026-11-30T00:00:00Z' WHERE id='CLI-R18-FRESH'`,
    );
    await pool.query(
      `UPDATE clientes SET source_updated_at='2024-01-01T00:00:00Z', razon_social='SHOULD-NOT-APPLY'
       WHERE id='CLI-R18-FRESH'`,
    );
    const { rows } = await pool.query<{ source_updated_at: Date; razon_social: string }>(
      `SELECT source_updated_at, razon_social FROM clientes WHERE id='CLI-R18-FRESH'`,
    );
    expect(rows[0].source_updated_at.toISOString().startsWith('2026-11-30')).toBe(true);
    expect(rows[0].razon_social).not.toBe('SHOULD-NOT-APPLY');
  });

  // --------------------------------------------------------------
  // CATEGORÍA 6 — Migración base vacía Y esquema anterior
  // --------------------------------------------------------------
  //
  // Nota: El pipeline completo (base vacía → aplicar 001-032 vs base 001-020
  // → aplicar 021-032 incremental) se corre en el script
  // `scripts/pg-cert-migrate-pipelines.ts` (fuera del test file para no
  // recrear la DB desde vitest). Aquí sólo validamos que el schema final
  // actual tenga las 43+ tablas esperadas.

  it('Pipeline schema final: >= 40 tablas BASE TABLE en public', async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'`,
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(40);
  });

  it('CATEGORÍA 7 — CHECK count >= 400 (constraints densidad aceptable)', async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM information_schema.table_constraints
       WHERE constraint_schema='public' AND constraint_type='CHECK'`,
    );
    expect(rows[0].n).toBeGreaterThanOrEqual(400);
  });
});
