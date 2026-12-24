/**
 * backfill-synthetic-geo.ts — Backfill sintético R18 §5.
 *
 * Genera clientes "C-synth-*" con mapping explícito provincia_codigo →
 * localidad.nombre (NO fuzzy auto, R17 §4 PR-021). Todos los registros
 * pasan por los triggers:
 *   - assert_geo_coherence (localidad.provincia_codigo == cliente.provincia_codigo).
 *   - prevent_stale_sync_overwrite (writes con source_updated_at older se ignoran).
 *
 * Uso:
 *   POSTGRES_PORT=5439 pnpm --filter @shimano/db tsx scripts/backfill-synthetic-geo.ts
 *
 * SEGURIDAD: Solo se ejecuta contra PG embedded local. Datos sintéticos,
 * no corresponden a clientes reales (feedback: nunca usar datos de clientes
 * reales en fixtures). Todos los IDs llevan prefijo `C-synth-` para quedar
 * aislados y poder limpiarlos con `DELETE FROM clientes WHERE id LIKE 'C-synth-%'`.
 */
import { Pool } from 'pg';

type SyntheticRow = {
  id: string;
  razon_social: string;
  provincia_codigo: string;
  localidad_nombre: string;
};

/**
 * Mapping explícito (R17 §4 PR-021: NO fuzzy auto).
 * Cada fila declara provincia + localidad existente en el seed 021.
 */
const ROWS: SyntheticRow[] = [
  { id: 'C-synth-001', razon_social: 'Cliente Sintetico 001 CABA Palermo',  provincia_codigo: 'AR-C', localidad_nombre: 'Palermo' },
  { id: 'C-synth-002', razon_social: 'Cliente Sintetico 002 CABA Belgrano', provincia_codigo: 'AR-C', localidad_nombre: 'Belgrano' },
  { id: 'C-synth-003', razon_social: 'Cliente Sintetico 003 BA La Plata',   provincia_codigo: 'AR-B', localidad_nombre: 'La Plata' },
  { id: 'C-synth-004', razon_social: 'Cliente Sintetico 004 BA Quilmes',    provincia_codigo: 'AR-B', localidad_nombre: 'Quilmes' },
  { id: 'C-synth-005', razon_social: 'Cliente Sintetico 005 CBA Capital',   provincia_codigo: 'AR-X', localidad_nombre: 'Córdoba' },
  { id: 'C-synth-006', razon_social: 'Cliente Sintetico 006 SF Rosario',    provincia_codigo: 'AR-S', localidad_nombre: 'Rosario' },
  { id: 'C-synth-007', razon_social: 'Cliente Sintetico 007 SF Santa Fe',   provincia_codigo: 'AR-S', localidad_nombre: 'Santa Fe' },
  { id: 'C-synth-008', razon_social: 'Cliente Sintetico 008 BA Mar del Plata', provincia_codigo: 'AR-B', localidad_nombre: 'Mar del Plata' },
  { id: 'C-synth-009', razon_social: 'Cliente Sintetico 009 CBA Villa Maria', provincia_codigo: 'AR-X', localidad_nombre: 'Villa María' },
  { id: 'C-synth-010', razon_social: 'Cliente Sintetico 010 SF Rafaela',    provincia_codigo: 'AR-S', localidad_nombre: 'Rafaela' },
];

async function main(): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });
  try {
    let inserted = 0;
    let updated = 0;
    let rejected = 0;
    for (const r of ROWS) {
      // Resolver localidad_id explícitamente.
      const { rows: loc } = await pool.query<{ id: number }>(
        'SELECT id FROM localidades WHERE provincia_codigo=$1 AND nombre=$2',
        [r.provincia_codigo, r.localidad_nombre],
      );
      if (loc.length === 0) {
        console.error(`[backfill-geo] mapping INCONSISTENTE: ${r.provincia_codigo} / ${r.localidad_nombre} no existe`);
        rejected++;
        continue;
      }
      try {
        const res = await pool.query(
          `INSERT INTO clientes (id, razon_social, provincia_codigo, localidad_id,
                                  source_system, source_updated_at, sync_status)
           VALUES ($1,$2,$3,$4,'manual', NOW(), 'ok')
           ON CONFLICT (id) DO UPDATE SET
             razon_social = EXCLUDED.razon_social,
             provincia_codigo = EXCLUDED.provincia_codigo,
             localidad_id = EXCLUDED.localidad_id,
             source_updated_at = NOW(),
             sync_status = 'ok'
           RETURNING xmax = 0 AS inserted`,
          [r.id, r.razon_social, r.provincia_codigo, loc[0].id],
        );
        if (res.rows[0]?.inserted) inserted++;
        else updated++;
      } catch (err) {
        console.error(`[backfill-geo] REJECT ${r.id}:`, (err as Error).message);
        rejected++;
      }
    }
    // Verificación: todos los sintéticos tienen coherencia geo.
    const { rows: inconsistent } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM clientes c
       LEFT JOIN localidades l ON l.id = c.localidad_id
       WHERE c.id LIKE 'C-synth-%'
         AND c.localidad_id IS NOT NULL
         AND c.provincia_codigo <> l.provincia_codigo`,
    );
    const inconsistentN = inconsistent[0].n;
    console.log(
      JSON.stringify(
        {
          script: 'backfill-synthetic-geo',
          rows_total: ROWS.length,
          inserted,
          updated,
          rejected,
          inconsistent: inconsistentN,
          trigger_assert_geo_coherence_passed: inconsistentN === 0,
        },
        null,
        2,
      ),
    );
    if (rejected > 0 || inconsistentN > 0) process.exit(2);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[backfill-geo] FAILED', err);
  process.exit(1);
});
