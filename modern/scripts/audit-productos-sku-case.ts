/**
 * audit-productos-sku-case.ts — R24 P1.D-i §C
 *
 * Auditoria read-only de colisiones case-insensitive en productos.sku.
 *
 * Contexto:
 *   - Schema PG: `sku TEXT PRIMARY KEY` (case-sensitive).
 *   - Regex de validacion: `^[A-Za-z0-9-]{3,32}$` (permite ambos cases).
 *   - Firestore legacy puede haber side-loaded el mismo producto con
 *     cases distintos (e.g. "SKU-001" y "sku-001"), que modern distingue
 *     como 2 filas pero el equipo comercial probablemente considera 1 SKU.
 *
 * Que hace este script:
 *   1. GROUP BY LOWER(sku) con HAVING COUNT(*) > 1.
 *   2. Lista las variantes en cada colision.
 *   3. Imprime diagnostico legible.
 *
 * Que NO hace:
 *   - NO fusiona filas.
 *   - NO crea UNIQUE INDEX sobre LOWER(sku) (eso quedaria para R25 si
 *     el conteo de colisiones es cero o ya se reconciliaron).
 *   - NO actualiza referencias de pedido_lineas, stock, etc.
 *
 * Uso:
 *   pnpm --filter @shimano/db exec tsx ../../scripts/audit-productos-sku-case.ts
 *
 * Exit codes:
 *   0 = sin colisiones.
 *   1 = colisiones detectadas (escalar a equipo comercial).
 */

import { Pool } from 'pg';

interface CollisionRow {
  readonly sku_lower: string;
  readonly qty: string;
  readonly variantes: string[];
}

async function main(): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });

  console.log('[audit-productos-sku-case] R24 P1.D-i §C — read-only audit');
  console.log('[audit-productos-sku-case] busca filas con LOWER(sku) duplicado');
  console.log('');

  try {
    const { rows } = await pool.query<CollisionRow>(
      `SELECT LOWER(sku) AS sku_lower,
              COUNT(*)::text AS qty,
              ARRAY_AGG(sku ORDER BY sku) AS variantes
         FROM productos
        GROUP BY LOWER(sku)
       HAVING COUNT(*) > 1
        ORDER BY qty DESC, sku_lower ASC`,
    );

    if (rows.length === 0) {
      console.log('[audit-productos-sku-case] OK: no se detectaron colisiones case.');
      console.log('[audit-productos-sku-case] Candidato para R25+: CREATE UNIQUE INDEX idx_productos_sku_lower ON productos(LOWER(sku));');
      process.exitCode = 0;
    } else {
      console.log(
        `[audit-productos-sku-case] COLISIONES DETECTADAS: ${rows.length} grupos.`,
      );
      for (const r of rows) {
        console.log(`  sku_lower='${r.sku_lower}'  qty=${r.qty}  variantes=[${r.variantes.join(', ')}]`);
      }
      console.log('');
      console.log('[audit-productos-sku-case] Accion: NO fusionar automaticamente.');
      console.log('[audit-productos-sku-case] Escalar a equipo comercial para definir SKU canonico por grupo.');
      console.log('[audit-productos-sku-case] NO crear UNIQUE INDEX sobre LOWER(sku) hasta reconciliacion manual (fallaria).');
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[audit-productos-sku-case] FAILED', err);
  process.exit(2);
});
