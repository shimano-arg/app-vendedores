/**
 * audit-targets-month.ts — R24 P1.D-i §B
 *
 * Auditoria read-only del rango de valores en targets.month.
 *
 * Contrato esperado (R15/R17):
 *   - Schema PG moderno: month CHECK (0-11). Enero=0, Diciembre=11.
 *   - Legacy (index.html) enviaba 1-12 y convertia a 0-11 via
 *     `monthIdx = parseInt(m[2], 10) - 1`.
 *
 * Que hace este script:
 *   1. Imprime distribucion `SELECT month, COUNT(*)` ordenada.
 *   2. Detecta filas fuera de rango (month < 0 OR month > 11).
 *   3. Imprime diagnostico legible.
 *
 * Que NO hace:
 *   - NO modifica ninguna fila.
 *   - NO sugiere UPDATEs automatizados.
 *   - Es solo-lectura. Si hay drift, Mariano decide reconciliacion manual.
 *
 * Uso:
 *   pnpm --filter @shimano/db exec tsx ../../scripts/audit-targets-month.ts
 *
 * Exit codes:
 *   0 = healthy (todo en 0-11)
 *   1 = drift detectado (fuera de rango) — no bloquea runs productivos,
 *       pero sirve de senal para CI opcional.
 */

import { Pool } from 'pg';

interface DistributionRow {
  readonly month: number;
  readonly count: string;
}

interface OutOfRangeRow {
  readonly vendedor_id: string | null;
  readonly year: number;
  readonly month: number;
  readonly count: string;
}

async function main(): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });

  console.log('[audit-targets-month] R24 P1.D-i §B — read-only audit');
  console.log('[audit-targets-month] contrato esperado: month ∈ [0, 11]');
  console.log('');

  try {
    // 1. Distribucion general.
    const dist = await pool.query<DistributionRow>(
      'SELECT month, COUNT(*)::text AS count FROM targets GROUP BY month ORDER BY month ASC',
    );
    console.log('[audit-targets-month] distribucion mensual (DISTINCT month):');
    if (dist.rows.length === 0) {
      console.log('  (tabla vacia: sin rows en targets)');
    } else {
      for (const row of dist.rows) {
        const marker = row.month < 0 || row.month > 11 ? ' <-- FUERA DE RANGO' : '';
        console.log(`  month=${row.month}  count=${row.count}${marker}`);
      }
    }
    console.log('');

    // 2. Filas fuera de rango.
    const outOfRange = await pool.query<OutOfRangeRow>(
      `SELECT vendedor_id, year, month, COUNT(*)::text AS count
         FROM targets
        WHERE month < 0 OR month > 11
        GROUP BY vendedor_id, year, month
        ORDER BY year DESC, month ASC`,
    );
    if (outOfRange.rows.length === 0) {
      console.log('[audit-targets-month] OK: no se detectaron filas fuera de [0, 11].');
      process.exitCode = 0;
    } else {
      console.log(
        `[audit-targets-month] DRIFT DETECTADO: ${outOfRange.rows.length} grupos fuera de rango.`,
      );
      for (const r of outOfRange.rows) {
        console.log(
          `  vendedor=${r.vendedor_id ?? 'NULL'} year=${r.year} month=${r.month} count=${r.count}`,
        );
      }
      console.log('');
      console.log('[audit-targets-month] Accion: NO ejecutar UPDATE automatico.');
      console.log('[audit-targets-month] Escalar a equipo comercial para definir origen (1-12 legacy no convertido?).');
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[audit-targets-month] FAILED', err);
  process.exit(2);
});
