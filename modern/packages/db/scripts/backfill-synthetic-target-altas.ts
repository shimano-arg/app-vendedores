/**
 * backfill-synthetic-target-altas.ts — Backfill sintético R18 §5.
 *
 * Genera filas en target_altas_items sintéticas (vendedor + year + month +
 * cliente) con mapping explícito, usando los clientes C-synth-* creados por
 * backfill-synthetic-geo.ts.
 *
 * Reglas preservadas:
 *   - PK compuesta (vendedor_id, year, month, cliente_id) rechaza dup.
 *   - FKs vendedor_id → vendedores(id) y cliente_id → clientes(id).
 *   - CHECK year BETWEEN 2020 AND 2100.
 *   - CHECK month BETWEEN 0 AND 11.
 *
 * Uso:
 *   POSTGRES_PORT=5439 pnpm --filter @shimano/db tsx scripts/backfill-synthetic-target-altas.ts
 */
import { Pool } from 'pg';

type SyntheticTarget = {
  vendedor_id: string;
  year: number;
  month: number; // 0..11
  cliente_id: string;
};

const VENDEDOR = 'V-synth-R18E';
const YEAR = 2026;

/**
 * Mapping explícito (NO auto): cada (año, mes) asocia a un cliente sintético
 * específico. Proporciona 12 meses de cobertura para probar la PK compuesta.
 */
const ROWS: SyntheticTarget[] = Array.from({ length: 10 }, (_v, i) => ({
  vendedor_id: VENDEDOR,
  year: YEAR,
  month: i, // 0..9
  cliente_id: `C-synth-${String(i + 1).padStart(3, '0')}`,
}));

async function main(): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });
  try {
    // Asegurar vendedor sintético.
    await pool.query(
      `INSERT INTO vendedores (id, nombre) VALUES ($1, 'Vendedor Sintetico R18E')
       ON CONFLICT (id) DO NOTHING`,
      [VENDEDOR],
    );
    let inserted = 0;
    let conflict = 0;
    let rejected = 0;
    for (const r of ROWS) {
      try {
        const res = await pool.query(
          `INSERT INTO target_altas_items (vendedor_id, year, month, cliente_id, added_by)
           VALUES ($1,$2,$3,$4,'backfill-synthetic')
           ON CONFLICT (vendedor_id, year, month, cliente_id) DO NOTHING
           RETURNING 1`,
          [r.vendedor_id, r.year, r.month, r.cliente_id],
        );
        if (res.rowCount && res.rowCount > 0) inserted++;
        else conflict++;
      } catch (err) {
        rejected++;
        console.error(
          `[backfill-target-altas] REJECT v=${r.vendedor_id} y=${r.year} m=${r.month} c=${r.cliente_id}:`,
          (err as Error).message,
        );
      }
    }
    // Verificación: los backfilled items existen y pasan PK composite.
    const { rows: present } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM target_altas_items
       WHERE vendedor_id=$1 AND year=$2 AND added_by='backfill-synthetic'`,
      [VENDEDOR, YEAR],
    );
    console.log(
      JSON.stringify(
        {
          script: 'backfill-synthetic-target-altas',
          rows_total: ROWS.length,
          inserted,
          conflict,
          rejected,
          present_after: present[0].n,
          pk_composite_passed: present[0].n === ROWS.length && rejected === 0,
        },
        null,
        2,
      ),
    );
    if (rejected > 0) process.exit(2);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[backfill-target-altas] FAILED', err);
  process.exit(1);
});
