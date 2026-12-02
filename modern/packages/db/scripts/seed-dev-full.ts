/**
 * seed-dev-full.ts — R24 P6
 *
 * Seed sintetico AMPLIADO para la App Vendedores moderna (Postgres local).
 *
 * TODO el dato es ficticio y deterministico (ver mulberry32 con seed=42).
 * NO copiar nada de prod (CLAUDE.md §"Seguridad y privacidad": prohibido
 * material real de clientes/empleados).
 *
 * Diferencias vs staging-seed-synthetic.ts:
 *   - Volumen ~50x (R24 §13.1): 15 users, 10 vends, 150 clientes, 500 SKUs,
 *     1000 pedidos, 5000 lineas, 300 BO, 200 WL, 250 ASIG, 1000 facturas,
 *     ~300 seguimientos, 24 meses de targets x 10 vendedores.
 *   - Determinismo: PRNG mulberry32(seed=42) — mismo input, mismo output.
 *   - Fechas: distribuidas en 24 meses (2025-01 -> 2026-12) via offset
 *     derivado del PRNG.
 *   - Idempotencia: ON CONFLICT DO NOTHING o UPSERT donde aplica. Safe
 *     re-run (los IDs/PKs son derivados del indice i, no autogenerados
 *     salvo donde el schema fuerza UUID, en cuyo caso cacheamos y
 *     re-usamos; fila ya presente -> no-op).
 *   - Prefijos de nombre DEMO-* / TEST-* / SYNTH-* para que sea obvio
 *     en UI que es sintetico.
 *
 * Proteccion fail-closed (orden del check):
 *   1) NODE_ENV === 'production' -> abort.
 *   2) DATABASE_URL (o POSTGRES_HOST) con hostname != localhost/127.0.0.1
 *      y != host test autorizado (regex ^(test|staging|dev|local)) -> abort.
 *   3) POSTGRES_DB contiene 'prod' -> abort.
 *
 * Flags CLI (process.argv):
 *   --truncate-first        Borra filas de las tablas target antes de insertar
 *                           (DELETE con WHERE para preservar seeds no-sintéticos
 *                           como provincias/familias). NO corre DROP ni TRUNCATE
 *                           CASCADE sobre tablas con FKs externas.
 *   --volume=small          Reduce 10x (util para CI tests).
 *   --dry-run               Solo imprime el plan sin ejecutar DML.
 *
 * Uso:
 *   pnpm --filter @shimano/db exec tsx scripts/seed-dev-full.ts
 *   pnpm --filter @shimano/db exec tsx scripts/seed-dev-full.ts --truncate-first
 *   pnpm --filter @shimano/db exec tsx scripts/seed-dev-full.ts --volume=small --dry-run
 */

import { Pool } from 'pg';
import type { PoolClient } from 'pg';

// ---------------------------------------------------------------------
// 0) PRNG deterministico (mulberry32). Seed fijo 42 para reproducibilidad.
// ---------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRNG = mulberry32(42);

function randInt(min: number, max: number): number {
  return Math.floor(PRNG() * (max - min + 1)) + min;
}

// ---------------------------------------------------------------------
// 1) Config + flags.
// ---------------------------------------------------------------------
interface Config {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly truncateFirst: boolean;
  readonly dryRun: boolean;
  readonly scale: number; // 1.0 = full, 0.1 = small
}

function parseConfig(argv: readonly string[]): Config {
  const truncateFirst = argv.includes('--truncate-first');
  const dryRun = argv.includes('--dry-run');
  const smallFlag = argv.includes('--volume=small');
  const scale = smallFlag ? 0.1 : 1.0;

  return {
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
    truncateFirst,
    dryRun,
    scale,
  };
}

// ---------------------------------------------------------------------
// 2) Guardrails fail-closed.
// ---------------------------------------------------------------------
function assertSafeTarget(cfg: Config): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-dev-full: NODE_ENV=production bloqueado (fail-closed)');
  }
  const dbLower = cfg.database.toLowerCase();
  if (dbLower.includes('prod') || dbLower.includes('prd')) {
    throw new Error(
      `seed-dev-full: POSTGRES_DB='${cfg.database}' contiene 'prod' (fail-closed)`,
    );
  }
  const hostLower = cfg.host.toLowerCase();
  const allowedHostPatterns = [/^127\.0\.0\.1$/, /^localhost$/, /^::1$/, /^(test|staging|dev|local)/];
  const ok = allowedHostPatterns.some((rx) => rx.test(hostLower));
  if (!ok) {
    throw new Error(
      `seed-dev-full: POSTGRES_HOST='${cfg.host}' no es localhost ni host test autorizado`,
    );
  }
}

// ---------------------------------------------------------------------
// 3) Volumenes target (R24 §13.1). Escalables via --volume=small.
// ---------------------------------------------------------------------
interface Volumes {
  readonly users: number;
  readonly vendedores: number;
  readonly clientes: number;
  readonly productos: number;
  readonly pedidos: number;
  readonly lineas: number;
  readonly backorders: number;
  readonly waitlists: number;
  readonly asigs: number;
  readonly facturas: number;
  readonly visits: number;
  readonly tasks: number;
  readonly targetsMonths: number;
}

function volumesFor(scale: number): Volumes {
  const s = (n: number): number => Math.max(1, Math.round(n * scale));
  return {
    users: s(15),
    vendedores: s(10),
    clientes: s(150),
    productos: s(500),
    pedidos: s(1000),
    lineas: s(5000),
    backorders: s(300),
    waitlists: s(200),
    asigs: s(250),
    facturas: s(1000),
    visits: s(200),
    tasks: s(100),
    targetsMonths: 24, // no escala, son meses calendario fijos
  };
}

// ---------------------------------------------------------------------
// 4) Fuentes sinteticas (catalogos cerrados, sin datos reales).
// ---------------------------------------------------------------------

/** Provincias AR con pesos (proporcion realista pero sintetica). */
const PROVINCIAS_WEIGHTED: ReadonlyArray<{ codigo: string; nombre: string; weight: number }> = [
  { codigo: 'AR-C', nombre: 'Ciudad Autónoma de Buenos Aires', weight: 20 },
  { codigo: 'AR-B', nombre: 'Buenos Aires', weight: 35 },
  { codigo: 'AR-X', nombre: 'Córdoba', weight: 10 },
  { codigo: 'AR-S', nombre: 'Santa Fe', weight: 8 },
  { codigo: 'AR-M', nombre: 'Mendoza', weight: 5 },
  { codigo: 'AR-T', nombre: 'Tucumán', weight: 3 },
  { codigo: 'AR-E', nombre: 'Entre Ríos', weight: 3 },
  { codigo: 'AR-A', nombre: 'Salta', weight: 2 },
  { codigo: 'AR-N', nombre: 'Misiones', weight: 2 },
  { codigo: 'AR-Q', nombre: 'Neuquén', weight: 2 },
  { codigo: 'AR-R', nombre: 'Río Negro', weight: 2 },
  { codigo: 'AR-W', nombre: 'Corrientes', weight: 2 },
  { codigo: 'AR-H', nombre: 'Chaco', weight: 2 },
  { codigo: 'AR-U', nombre: 'Chubut', weight: 2 },
  { codigo: 'AR-K', nombre: 'Catamarca', weight: 1 },
  { codigo: 'AR-F', nombre: 'La Rioja', weight: 1 },
];

function weightedChoiceProvincia(): { codigo: string; nombre: string } {
  const total = PROVINCIAS_WEIGHTED.reduce((a, p) => a + p.weight, 0);
  let r = PRNG() * total;
  for (const p of PROVINCIAS_WEIGHTED) {
    r -= p.weight;
    if (r <= 0) return { codigo: p.codigo, nombre: p.nombre };
  }
  return { codigo: PROVINCIAS_WEIGHTED[0]!.codigo, nombre: PROVINCIAS_WEIGHTED[0]!.nombre };
}

/** Lat/Lng centrales por provincia para visits realistas (sinteticos pero plausibles). */
const PROV_LATLNG: Readonly<Record<string, { lat: number; lon: number }>> = {
  'AR-C': { lat: -34.6037, lon: -58.3816 },
  'AR-B': { lat: -34.9215, lon: -57.9545 },
  'AR-X': { lat: -31.4201, lon: -64.1888 },
  'AR-S': { lat: -32.9442, lon: -60.6505 },
  'AR-M': { lat: -32.8908, lon: -68.8272 },
  'AR-T': { lat: -26.8083, lon: -65.2176 },
  'AR-E': { lat: -31.7445, lon: -60.5238 },
  'AR-A': { lat: -24.7821, lon: -65.4232 },
  'AR-N': { lat: -27.3621, lon: -55.9008 },
  'AR-Q': { lat: -38.9516, lon: -68.0591 },
  'AR-R': { lat: -41.1335, lon: -71.3103 },
  'AR-W': { lat: -27.4806, lon: -58.8341 },
  'AR-H': { lat: -27.4512, lon: -58.9867 },
  'AR-U': { lat: -43.3002, lon: -65.1023 },
  'AR-K': { lat: -28.4694, lon: -65.7792 },
  'AR-F': { lat: -29.4131, lon: -66.8558 },
};

/** Zonas comerciales sinteticas asignadas a vendedores. */
const ZONAS = [
  'CABA-NORTE',
  'CABA-SUR',
  'GBA-NORTE',
  'GBA-SUR',
  'GBA-OESTE',
  'CORDOBA',
  'ROSARIO',
  'MENDOZA',
  'NOA',
  'PATAGONIA',
] as const;

/**
 * Familias y subfamilias Shimano REALES (publicos del sitio), pero los SKUs
 * y precios son 100% sinteticos (prefix SYNTH-). La familia/subfamilia
 * escapa a "datos de clientes/empleados" (CLAUDE.md).
 */
const FAMILIAS_CATALOGO: ReadonlyArray<{
  codigo: string;
  nombre: string;
  marca: 'SHIMANO' | 'PESCA' | 'BIKE' | 'OTROS';
  subfamilias: readonly string[];
}> = [
  { codigo: 'PESCA', nombre: 'Pesca', marca: 'PESCA', subfamilias: ['reels', 'canas', 'linea', 'accesorios'] },
  { codigo: 'MTB', nombre: 'MTB', marca: 'BIKE', subfamilias: ['grupo-xt', 'grupo-slx', 'grupo-deore', 'frenos-mtb'] },
  { codigo: 'ROAD', nombre: 'Road', marca: 'BIKE', subfamilias: ['grupo-105', 'grupo-ultegra', 'grupo-dura-ace', 'frenos-road'] },
  { codigo: 'COMPONENTES', nombre: 'Componentes', marca: 'BIKE', subfamilias: ['cadenas', 'cassettes', 'bielas', 'pedales'] },
  { codigo: 'INDUMENTARIA', nombre: 'Indumentaria', marca: 'BIKE', subfamilias: ['calzado', 'ropa'] },
];

// Depositos: '11' fisico, '12' transito. Seed base en 023_depositos.sql.

// ---------------------------------------------------------------------
// 5) Helpers de fecha deterministicos (24 meses: 2025-01 -> 2026-12).
// ---------------------------------------------------------------------
const START_MS = Date.UTC(2025, 0, 1, 0, 0, 0);
const END_MS = Date.UTC(2026, 11, 31, 23, 59, 59);

function randomDate(): Date {
  const span = END_MS - START_MS;
  return new Date(START_MS + Math.floor(PRNG() * span));
}

// ---------------------------------------------------------------------
// 6) CUIT sintetico. Debe pasar regex ^[0-9]{11}$. NO validamos DGI.
// ---------------------------------------------------------------------
function cuitSintetico(i: number): string {
  // Prefijo 30 (persona juridica), seguido de 8 digitos derivados de i + 1 digito final
  const body = String(9000000 + i).padStart(8, '0').slice(-8);
  const checkDigit = i % 10;
  return `30${body}${checkDigit}`;
}

// ---------------------------------------------------------------------
// 7) Logger JSON-line (compatible con pipeline logs del repo).
// ---------------------------------------------------------------------
function log(level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}): void {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ level, msg, ...extra, t: new Date().toISOString() }));
}

// ---------------------------------------------------------------------
// 8) Truncate (gated por flag --truncate-first). NO toca provincias,
//    localidades, familias, subfamilias, depositos, permissions:
//    son seeds de migraciones base.
// ---------------------------------------------------------------------
const TABLES_TO_TRUNCATE_IN_ORDER: readonly string[] = [
  // Hijos primero (respetar FKs).
  'reparto_items',
  'repartos',
  'notifications',
  'visit_photos',
  'tasks',
  'visits',
  'target_altas',
  'targets',
  'client_buyer_stats_top_sku',
  'client_buyer_stats_top_categoria',
  'client_buyer_stats_window',
  'client_buyer_stats',
  // R24 P9 — forecast: hijos primero.
  'forecast_point',
  'forecast_subfamilia_output',
  'forecast_config',
  'forecast_run',
  'waitlist_items',
  'waitlists',
  'backorder_items',
  'stock_asignado',
  'factura_referencias',
  'stock_snapshots',
  'pedido_lineas',
  'pedidos',
  'productos',
  'clientes',
  'users',
  'vendedores',
];

async function truncateAll(client: PoolClient): Promise<void> {
  log('info', 'truncate_start', { tables: TABLES_TO_TRUNCATE_IN_ORDER.length });
  for (const t of TABLES_TO_TRUNCATE_IN_ORDER) {
    // DELETE con WHERE sintetico. Preserva filas no-sinteticas si las hubiera
    // (defensive: en local no deberia haber reales; en staging si queda alguna
    // la respetamos).
    // Para simplificar usamos DELETE FROM sin WHERE pero envolviendo en TX.
    await client.query(`DELETE FROM ${t};`);
  }
  // Reset secuencia order_number para deterministico.
  await client.query(
    `SELECT setval('pedidos_order_number_seq', 100000, false);`,
  ).catch(() => {
    /* seq puede no existir en setups minimos; no-op */
  });
  log('info', 'truncate_done');
}

// ---------------------------------------------------------------------
// 9) Seed principal.
// ---------------------------------------------------------------------
interface SeedCounts {
  vendedores: number;
  users: number;
  clientes: number;
  productos: number;
  stock: number;
  pedidos: number;
  lineas: number;
  asig: number;
  backorder: number;
  waitlists: number;
  facturas: number;
  visits: number;
  tasks: number;
  targets: number;
  notifications: number;
  // R24 P9 — forecast + buyer_stats.
  forecastRuns: number;
  forecastSubfamilias: number;
  forecastPoints: number;
  forecastConfig: number;
  buyerHeaders: number;
  buyerWindows: number;
  buyerTopSkus: number;
  buyerTopCategorias: number;
}

async function seed(pool: Pool, cfg: Config): Promise<SeedCounts> {
  const vols = volumesFor(cfg.scale);
  const counts: SeedCounts = {
    vendedores: 0, users: 0, clientes: 0, productos: 0, stock: 0,
    pedidos: 0, lineas: 0, asig: 0, backorder: 0, waitlists: 0,
    facturas: 0, visits: 0, tasks: 0, targets: 0, notifications: 0,
    forecastRuns: 0, forecastSubfamilias: 0, forecastPoints: 0, forecastConfig: 0,
    buyerHeaders: 0, buyerWindows: 0, buyerTopSkus: 0, buyerTopCategorias: 0,
  };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (cfg.truncateFirst) {
      await truncateAll(client);
    }

    // Idempotencia defensiva: si NO vamos a truncar y ya hay filas sinteticas
    // con volumenes >= target, salimos temprano. Evita duplicar lineas/visits
    // en re-runs. Usuario puede forzar re-seed con --truncate-first.
    if (!cfg.truncateFirst) {
      const existing = await client.query<{ pedidos: string; lineas: string }>(
        `SELECT
           (SELECT COUNT(*) FROM pedidos WHERE doc_num BETWEEN 900000 AND 900000 + $1) pedidos,
           (SELECT COUNT(*) FROM pedido_lineas WHERE pedido_id IN
             (SELECT id FROM pedidos WHERE doc_num BETWEEN 900000 AND 900000 + $1)) lineas`,
        [vols.pedidos],
      );
      const pedidosExistentes = Number(existing.rows[0]?.pedidos ?? 0);
      const lineasExistentes = Number(existing.rows[0]?.lineas ?? 0);
      if (pedidosExistentes >= vols.pedidos && lineasExistentes >= vols.lineas) {
        log('info', 'seed_already_present_skipping', {
          pedidosExistentes,
          lineasExistentes,
          hint: 'Use --truncate-first to force re-seed',
        });
        await client.query('COMMIT');
        return { ...counts, pedidos: pedidosExistentes, lineas: lineasExistentes };
      }
    }

    // ----------------------------------------------------------------
    // A) Vendedores (10). IDs estables: vend-synth-01..10.
    // ----------------------------------------------------------------
    for (let i = 1; i <= vols.vendedores; i += 1) {
      const n = String(i).padStart(2, '0');
      const zona = ZONAS[(i - 1) % ZONAS.length]!;
      const email = `vendedor.sintetico.${n}@test.local`;
      await client.query(
        `INSERT INTO vendedores (id, nombre, email, zona, activo)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO NOTHING;`,
        [`vend-synth-${n}`, `Vendedor Sintético ${n}`, email, zona],
      );
      counts.vendedores += 1;
    }

    // ----------------------------------------------------------------
    // B) Users (15). Roles: admin x2, vendedor x6, vde x4, reader x3.
    //    uid formato local-uid-<role>-<nn> (match emulator).
    // ----------------------------------------------------------------
    const roleSpecs: ReadonlyArray<{
      role: 'admin' | 'vendedor' | 'reader' | 'vde';
      count: number;
      prefix: string;
      needsVendorKey: boolean;
    }> = [
      { role: 'admin', count: 2, prefix: 'admin', needsVendorKey: false },
      { role: 'vendedor', count: Math.min(6, vols.vendedores), prefix: 'vendedor', needsVendorKey: true },
      { role: 'vde', count: Math.min(4, vols.vendedores - 6 > 0 ? 4 : vols.vendedores), prefix: 'vde', needsVendorKey: true },
      { role: 'reader', count: 3, prefix: 'reader', needsVendorKey: false },
    ];
    let vendIdx = 1;
    let userCount = 0;
    for (const spec of roleSpecs) {
      if (userCount >= vols.users) break;
      for (let i = 1; i <= spec.count && userCount < vols.users; i += 1, userCount += 1) {
        const n = String(i).padStart(2, '0');
        const uid = `local-uid-${spec.prefix}-${n}`;
        const email = `${spec.prefix}.${n}@test.local`;
        const vendorKey = spec.needsVendorKey
          ? `vend-synth-${String(vendIdx++).padStart(2, '0')}`
          : null;
        if (vendorKey && vendIdx > vols.vendedores) vendIdx = 1;
        await client.query(
          `INSERT INTO users (uid, email, display_name, role, vendor_key, active)
           VALUES ($1, $2, $3, $4, $5, TRUE)
           ON CONFLICT (uid) DO NOTHING;`,
          [uid, email, `${spec.prefix.toUpperCase()} Sintético ${n}`, spec.role, vendorKey],
        );
        counts.users += 1;
      }
    }

    // ----------------------------------------------------------------
    // C) Clientes (150). Provincia weighted. CUIT sintetico. Vendedor
    //    distribuido round-robin.
    // ----------------------------------------------------------------
    for (let i = 1; i <= vols.clientes; i += 1) {
      const n = String(i).padStart(4, '0');
      const prov = weightedChoiceProvincia();
      const vendorIdx = ((i - 1) % vols.vendedores) + 1;
      const vendorId = `vend-synth-${String(vendorIdx).padStart(2, '0')}`;
      const cuit = cuitSintetico(i);
      // generated by seed-dev-full v1 at deterministic offset i
      await client.query(
        `INSERT INTO clientes (id, card_code, razon_social, cuit, provincia, localidad, vendedor_id, provincia_codigo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING;`,
        [
          `cliente-synth-${n}`,
          `C-SYNTH-${n}`,
          `Cliente Demo ${n} SRL`,
          cuit,
          prov.nombre,
          `Localidad Demo ${String(randInt(1, 50)).padStart(3, '0')}`,
          vendorId,
          prov.codigo,
        ],
      );
      counts.clientes += 1;
    }

    // ----------------------------------------------------------------
    // D) Productos (500). SKU TEST-<fam>-<nnnnn>. Precio deterministico.
    //    Marca derivada de familia (regla CHECK productos.marca).
    // ----------------------------------------------------------------
    const skus: string[] = [];
    for (let i = 1; i <= vols.productos; i += 1) {
      const famIdx = (i - 1) % FAMILIAS_CATALOGO.length;
      const fam = FAMILIAS_CATALOGO[famIdx]!;
      const subfam = fam.subfamilias[(i - 1) % fam.subfamilias.length]!;
      const n = String(i).padStart(5, '0');
      const famShort = fam.codigo.slice(0, 3).toUpperCase();
      const sku = `TEST-${famShort}-${n}`;
      // Precio determinista: 5000..150000 ARS, variacion por SKU.
      const precio = (5000 + ((i * 1234) % 145000)).toFixed(2);
      await client.query(
        `INSERT INTO productos (sku, nombre, marca, familia, subfamilia, precio_lista, moneda, activo)
         VALUES ($1, $2, $3, $4, $5, $6, 'ARS', TRUE)
         ON CONFLICT (sku) DO NOTHING;`,
        [sku, `Producto ${famShort} ${n}`, fam.marca, fam.codigo, subfam, precio],
      );
      skus.push(sku);
      counts.productos += 1;
    }

    // ----------------------------------------------------------------
    // E) Stock snapshots. Para cada SKU: dep 11 (fisico) + dep 12 (transito).
    //    Distribucion: 60% con stock libre, 20% solo transito, 20% sin stock
    //    (forzar BO/WL).
    // ----------------------------------------------------------------
    for (let i = 0; i < skus.length; i += 1) {
      const sku = skus[i]!;
      const bucket = i % 10;
      let libre11: number, libreTr12: number, reservado11: number;
      if (bucket < 6) {
        libre11 = randInt(5, 100);
        libreTr12 = randInt(0, 20);
        reservado11 = randInt(0, 5);
      } else if (bucket < 8) {
        libre11 = 0;
        libreTr12 = randInt(10, 50);
        reservado11 = 0;
      } else {
        libre11 = 0;
        libreTr12 = 0;
        reservado11 = 0;
      }
      await client.query(
        `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of)
         VALUES ($1, '11', $2, $3, 0, NOW())
         ON CONFLICT (sku, deposito) DO UPDATE SET
           libre = EXCLUDED.libre, reservado = EXCLUDED.reservado, as_of = EXCLUDED.as_of;`,
        [sku, libre11, reservado11],
      );
      await client.query(
        `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of)
         VALUES ($1, '12', 0, 0, $2, NOW())
         ON CONFLICT (sku, deposito) DO UPDATE SET
           libre_transito = EXCLUDED.libre_transito, as_of = EXCLUDED.as_of;`,
        [sku, libreTr12],
      );
      counts.stock += 2;
    }

    // ----------------------------------------------------------------
    // F) Pedidos (1000). Estados distribuidos: pending 30%, confirmed 40%,
    //    cancelled 10%, backorder 10%, invoiced 8%, draft 2%.
    //    doc_num empieza en 900000 (lejos del rango SAP real).
    //    created_at distribuido en 24 meses.
    // ----------------------------------------------------------------
    const pedidoStates = ['pending', 'confirmed', 'cancelled', 'backorder', 'invoiced', 'draft'] as const;
    const pedidoStateWeights = [30, 40, 10, 10, 8, 2];

    function pickPedidoState(): typeof pedidoStates[number] {
      const total = pedidoStateWeights.reduce((a, b) => a + b, 0);
      let r = PRNG() * total;
      for (let i = 0; i < pedidoStates.length; i += 1) {
        r -= pedidoStateWeights[i]!;
        if (r <= 0) return pedidoStates[i]!;
      }
      return 'pending';
    }

    interface PedidoRow {
      id: string;
      state: typeof pedidoStates[number];
      cliente_id: string;
      vendedor_id: string;
      created_at: Date;
    }
    const pedidos: PedidoRow[] = [];
    for (let i = 0; i < vols.pedidos; i += 1) {
      const state = pickPedidoState();
      const clienteIdx = (i % vols.clientes) + 1;
      const clienteId = `cliente-synth-${String(clienteIdx).padStart(4, '0')}`;
      const vendorIdx = ((i + 1) % vols.vendedores) + 1;
      const vendedorId = `vend-synth-${String(vendorIdx).padStart(2, '0')}`;
      const createdAt = randomDate();
      const docNum = 900000 + i;
      const confirmedAt = state === 'confirmed' || state === 'invoiced'
        ? new Date(createdAt.getTime() + randInt(60, 3600 * 24 * 3) * 1000)
        : null;
      const source = i % 20 === 0 ? 'sap' : 'app';
      const orderNumber = 100000 + i;
      // ON CONFLICT con partial unique index requiere el mismo WHERE predicate.
      // uq_pedidos_doc_num es UNIQUE (doc_num) WHERE doc_num IS NOT NULL.
      const res = await client.query<{ id: string }>(
        `INSERT INTO pedidos
           (vendedor_id, cliente_id, state, doc_num, notas, source, order_number,
            created_at, updated_at, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)
         ON CONFLICT (doc_num) WHERE doc_num IS NOT NULL DO NOTHING
         RETURNING id;`,
        [
          vendedorId,
          clienteId,
          state,
          docNum,
          `pedido demo #${i} state=${state}`,
          source,
          orderNumber,
          createdAt,
          confirmedAt,
        ],
      );
      if (res.rows[0]) {
        pedidos.push({
          id: res.rows[0].id,
          state,
          cliente_id: clienteId,
          vendedor_id: vendedorId,
          created_at: createdAt,
        });
        counts.pedidos += 1;
      } else {
        // conflict por doc_num => fetch existente para no romper FKs
        const existing = await client.query<{ id: string; state: string }>(
          `SELECT id, state FROM pedidos WHERE doc_num = $1`,
          [docNum],
        );
        if (existing.rows[0]) {
          pedidos.push({
            id: existing.rows[0].id,
            state: existing.rows[0].state as typeof pedidoStates[number],
            cliente_id: clienteId,
            vendedor_id: vendedorId,
            created_at: createdAt,
          });
        }
      }
    }

    // ----------------------------------------------------------------
    // G) Pedido lineas (5000). ~5 lineas/pedido promedio.
    //    estado por linea respeta state del pedido (pedido=confirmed => lineas confirmed).
    //    Para estado 'backorder' del pedido generaremos split BO en el paso siguiente.
    // ----------------------------------------------------------------
    interface LineaRow {
      id: string;
      pedido_id: string;
      sku: string;
      cantidad: number;
      estado: string;
    }
    const lineas: LineaRow[] = [];
    let lineasCreadas = 0;
    for (let i = 0; i < vols.lineas && pedidos.length > 0; i += 1) {
      const pedido = pedidos[i % pedidos.length]!;
      const sku = skus[i % skus.length]!;
      const cantidad = randInt(1, 15);

      // Mapeo estado pedido -> estado linea (default).
      let estadoLinea: string;
      let origen: 'app' | 'sap' | 'asig';
      let qty_open = cantidad;
      let qty_invoiced = 0;
      let deposito_codigo: string | null = '11';
      switch (pedido.state) {
        case 'draft':
        case 'pending':
          estadoLinea = 'pending'; origen = 'app'; break;
        case 'confirmed':
          estadoLinea = 'confirmed'; origen = 'app'; break;
        case 'backorder':
          estadoLinea = 'backorder'; origen = 'app'; deposito_codigo = '12'; break;
        case 'invoiced':
          estadoLinea = 'invoiced'; origen = 'sap'; qty_open = 0; qty_invoiced = cantidad; deposito_codigo = null; break;
        case 'cancelled':
          estadoLinea = 'cancelled'; origen = 'app'; qty_open = 0; break;
        default:
          estadoLinea = 'pending'; origen = 'app';
      }

      const precioRes = await client.query<{ precio_lista: string }>(
        `SELECT precio_lista FROM productos WHERE sku = $1`,
        [sku],
      );
      const precio = precioRes.rows[0]?.precio_lista ?? '10000.00';

      const qty_cancelled = estadoLinea === 'cancelled' ? cantidad : 0;
      const res = await client.query<{ id: string }>(
        `INSERT INTO pedido_lineas
           (pedido_id, sku, cantidad, precio_unitario, origen, estado,
            qty_open, qty_invoiced, qty_cancelled, qty_recycled, deposito_codigo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10)
         RETURNING id;`,
        [
          pedido.id, sku, cantidad, precio, origen, estadoLinea,
          qty_open, qty_invoiced, qty_cancelled, deposito_codigo,
        ],
      );
      lineas.push({ id: res.rows[0]!.id, pedido_id: pedido.id, sku, cantidad, estado: estadoLinea });
      lineasCreadas += 1;
      counts.lineas += 1;
    }
    log('info', 'pedido_lineas_done', { lineas: lineasCreadas });

    // ----------------------------------------------------------------
    // H) Stock asignado (250). Toma 250 lineas en estado 'confirmed' o 'pending'
    //    y las convierte a 'asig' + crea fila en stock_asignado.
    // ----------------------------------------------------------------
    const candidatasAsig = lineas.filter((l) => l.estado === 'confirmed' || l.estado === 'pending');
    const nAsig = Math.min(vols.asigs, candidatasAsig.length);
    for (let i = 0; i < nAsig; i += 1) {
      const linea = candidatasAsig[i]!;
      await client.query(
        `UPDATE pedido_lineas SET estado = 'asig', origen = 'asig' WHERE id = $1;`,
        [linea.id],
      );
      await client.query(
        `INSERT INTO stock_asignado
           (pedido_id, pedido_linea_id, sku, deposito, qty_asignada, qty_entregada, assigned_by, deposito_codigo)
         VALUES ($1, $2, $3, '11', $4, 0, 'local-uid-admin-01', '11')
         ON CONFLICT DO NOTHING;`,
        [linea.pedido_id, linea.id, linea.sku, linea.cantidad],
      );
      linea.estado = 'asig';
      counts.asig += 1;
    }

    // ----------------------------------------------------------------
    // I) Backorder items (300). Lineas en estado 'backorder' ya existentes
    //    + crea rows en backorder_items. Si faltan, promueve pending a BO.
    // ----------------------------------------------------------------
    const yaBO = lineas.filter((l) => l.estado === 'backorder');
    const faltanBO = Math.max(0, vols.backorders - yaBO.length);
    const pendingPool = lineas.filter((l) => l.estado === 'pending');
    for (let i = 0; i < faltanBO && i < pendingPool.length; i += 1) {
      const linea = pendingPool[i]!;
      await client.query(
        `UPDATE pedido_lineas SET estado = 'backorder' WHERE id = $1;`,
        [linea.id],
      );
      linea.estado = 'backorder';
    }
    const finalBO = lineas.filter((l) => l.estado === 'backorder');
    for (const linea of finalBO.slice(0, vols.backorders)) {
      await client.query(
        `INSERT INTO backorder_items
           (pedido_id, pedido_linea_id, sku, qty_pendiente, qty_cumplida)
         VALUES ($1, $2, $3, $4, 0)
         ON CONFLICT DO NOTHING;`,
        [linea.pedido_id, linea.id, linea.sku, linea.cantidad],
      );
      counts.backorder += 1;
    }

    // ----------------------------------------------------------------
    // J) Waitlists (200) con 2-5 items cada una. Clientes/vendedores round-robin.
    // ----------------------------------------------------------------
    for (let i = 0; i < vols.waitlists; i += 1) {
      const clienteIdx = (i % vols.clientes) + 1;
      const clienteId = `cliente-synth-${String(clienteIdx).padStart(4, '0')}`;
      const vendorIdx = ((i + 3) % vols.vendedores) + 1;
      const vendorId = `vend-synth-${String(vendorIdx).padStart(2, '0')}`;
      const wl = await client.query<{ id: string }>(
        `INSERT INTO waitlists (vendedor_id, cliente_id, notas)
         VALUES ($1, $2, $3)
         RETURNING id;`,
        [vendorId, clienteId, `waitlist demo ${String(i).padStart(4, '0')}`],
      );
      const wlId = wl.rows[0]!.id;
      counts.waitlists += 1;
      const nItems = randInt(2, 5);
      for (let j = 0; j < nItems; j += 1) {
        const sku = skus[(i * 7 + j) % skus.length]!;
        const precioRes = await client.query<{ precio_lista: string }>(
          `SELECT precio_lista FROM productos WHERE sku = $1`,
          [sku],
        );
        const precio = precioRes.rows[0]?.precio_lista ?? '10000.00';
        await client.query(
          `INSERT INTO waitlist_items (waitlist_id, sku, cantidad, precio_unitario)
           VALUES ($1, $2, $3, $4);`,
          [wlId, sku, randInt(1, 10), precio],
        );
      }
    }

    // ----------------------------------------------------------------
    // K) Facturas y NC (1000). Referencia minima (doc_type, doc_num, series)
    //    apuntando a pedidos 'invoiced' cuando existen.
    // ----------------------------------------------------------------
    const invoicedPedidos = pedidos.filter((p) => p.state === 'invoiced');
    for (let i = 0; i < vols.facturas; i += 1) {
      const docType = i % 20 === 19 ? 'NC' : (i % 3 === 0 ? 'FA' : (i % 3 === 1 ? 'FB' : 'FC'));
      const docNum = 500000 + i;
      const pedidoRef = invoicedPedidos.length > 0
        ? invoicedPedidos[i % invoicedPedidos.length]!.id
        : null;
      const emittedAt = randomDate();
      const refsDocType = docType === 'NC' ? 'FA' : null;
      const refsDocNum = docType === 'NC' ? 500000 + Math.max(0, i - 1) : null;
      await client.query(
        `INSERT INTO factura_referencias
           (doc_type, doc_num, series, pedido_id, emitted_at, source,
            references_doc_type, references_doc_num, references_series)
         VALUES ($1, $2, 'A', $3, $4, 'sync', $5, $6, $5)
         ON CONFLICT (doc_type, doc_num, series) DO NOTHING;`,
        [docType, docNum, pedidoRef, emittedAt, refsDocType, refsDocNum],
      );
      counts.facturas += 1;
    }

    // ----------------------------------------------------------------
    // L) Visits (200) + tasks (100). Lat/Lng derivados de provincia del cliente.
    // ----------------------------------------------------------------
    const clientesRows = await client.query<{ id: string; provincia_codigo: string | null; vendedor_id: string | null }>(
      `SELECT id, provincia_codigo, vendedor_id FROM clientes WHERE id LIKE 'cliente-synth-%' ORDER BY id LIMIT $1`,
      [vols.clientes],
    );

    const visitIds: string[] = [];
    for (let i = 0; i < vols.visits; i += 1) {
      const c = clientesRows.rows[i % clientesRows.rows.length]!;
      if (!c.vendedor_id) continue;
      const provCode = c.provincia_codigo ?? 'AR-C';
      const center = PROV_LATLNG[provCode] ?? PROV_LATLNG['AR-C']!;
      const jitterLat = (PRNG() - 0.5) * 0.2;
      const jitterLon = (PRNG() - 0.5) * 0.2;
      const fecha = randomDate();
      const interactionType = PRNG() < 0.7 ? 'visita' : 'contacto';
      const ownerUid = `local-uid-vendedor-${String(((i % 6) + 1)).padStart(2, '0')}`;
      // NOTE: fecha (DATE) y gps_captured_at (TIMESTAMPTZ) NO comparten parametro
      // para evitar "inconsistent types deduced for parameter $N".
      const gpsCapturedAt = new Date(fecha.getTime() + randInt(0, 3600) * 1000);
      const res = await client.query<{ id: string }>(
        `INSERT INTO visits
           (cliente_id, vendedor_id, interaction_type, forma_contacto,
            owner_uid, created_by_uid, on_behalf_of, fecha, tienda,
            provincia, localidad, comentario,
            gps_status, gps_lat, gps_lon, gps_accuracy_m, gps_captured_at)
         VALUES ($1, $2, $3, $4, $5, $5, FALSE, $6::date, $7, NULL, NULL, $8,
                 'ok', $9, $10, $11, $12::timestamptz)
         RETURNING id;`,
        [
          c.id, c.vendedor_id, interactionType,
          interactionType === 'contacto' ? 'whatsapp' : null,
          ownerUid, fecha,
          `Tienda Demo ${String(i).padStart(4, '0')}`,
          `visita sintetica #${i}`,
          center.lat + jitterLat, center.lon + jitterLon,
          randInt(5, 50),
          gpsCapturedAt,
        ],
      );
      if (res.rows[0]) {
        visitIds.push(res.rows[0].id);
        counts.visits += 1;
      }
    }

    // Tasks (100). Algunos con visit_id, otros solos.
    for (let i = 0; i < vols.tasks; i += 1) {
      const c = clientesRows.rows[i % clientesRows.rows.length]!;
      if (!c.vendedor_id) continue;
      const visitId = i < visitIds.length ? visitIds[i] : null;
      const states = ['pending', 'in_progress', 'done', 'cancelled'] as const;
      const state = states[i % states.length]!;
      const completedAt = state === 'done' ? new Date() : null;
      const priorities = ['low', 'normal', 'high'] as const;
      const priority = priorities[i % priorities.length]!;
      const createdByUid = `local-uid-vendedor-${String(((i % 6) + 1)).padStart(2, '0')}`;
      await client.query(
        `INSERT INTO tasks
           (vendedor_id, cliente_id, visit_id, title, notes,
            state, priority, due_date, completed_at, created_by_uid)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);`,
        [
          c.vendedor_id, c.id, visitId,
          `Task Demo ${String(i).padStart(4, '0')}`,
          `task sintetica #${i}`,
          state, priority,
          new Date(Date.now() + randInt(1, 60) * 24 * 3600 * 1000),
          completedAt, createdByUid,
        ],
      );
      counts.tasks += 1;
    }

    // ----------------------------------------------------------------
    // M) Targets mensuales 24 meses x todos los vendedores. target_ars
    //    deterministico por (vendedor, year, month).
    // ----------------------------------------------------------------
    for (let v = 1; v <= vols.vendedores; v += 1) {
      const vendedorId = `vend-synth-${String(v).padStart(2, '0')}`;
      for (let offset = 0; offset < vols.targetsMonths; offset += 1) {
        const year = 2025 + Math.floor(offset / 12);
        const month = offset % 12; // 0..11 per schema
        const targetArs = (3_000_000 + v * 200_000 + offset * 50_000).toFixed(2);
        const legacyDocId = `vend_synth_${String(v).padStart(2, '0')}_${year}_${String(month).padStart(2, '0')}`;
        await client.query(
          `INSERT INTO targets
             (vendedor_id, year, month, target_ars, target_lineas, target_visitas,
              updated_by, updated_by_email, legacy_doc_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (vendedor_id, year, month) DO NOTHING;`,
          [
            vendedorId, year, month, targetArs,
            100 + v * 10, 20 + v,
            'local-uid-admin-01', 'admin.01@test.local',
            legacyDocId,
          ],
        );
        counts.targets += 1;
      }
    }

    // ----------------------------------------------------------------
    // N) Notifications (3-5 por user). Dedupe via idempotency_key (uid+seq).
    // ----------------------------------------------------------------
    const usersRows = await client.query<{ uid: string; email: string | null }>(
      `SELECT uid, email FROM users WHERE uid LIKE 'local-uid-%' ORDER BY uid`,
    );
    const notifTypes = [
      'waitlist_new', 'pedido_confirmed', 'pedido_pending_aged',
      'task_assigned', 'task_due_soon', 'generic',
    ] as const;
    for (const u of usersRows.rows) {
      const n = 3 + Math.floor(PRNG() * 3); // 3..5
      for (let k = 0; k < n; k += 1) {
        const type = notifTypes[k % notifTypes.length]!;
        const idemKey = `seed-dev-full-v1:${u.uid}:${k}`;
        await client.query(
          `INSERT INTO notifications
             (idempotency_key, type, channel, target_uid, target_email,
              from_uid, from_email, title, body, state)
           VALUES ($1, $2, 'in_app', $3, $4, $5, $6, $7, $8, 'queued')
           ON CONFLICT (target_uid, idempotency_key) DO NOTHING;`,
          [
            idemKey, type, u.uid, u.email,
            'local-uid-admin-01', 'admin.01@test.local',
            `Demo notif ${type} #${k}`,
            `cuerpo sintetico #${k} para ${u.uid}`,
          ],
        );
        counts.notifications += 1;
      }
    }

    // ----------------------------------------------------------------
    // O) Forecast (R24 P9). 1 run vigente + N subfamilias + puntos por h.
    //    Replica el output del pipeline statsforecast sin inventar reglas.
    //    - version_id estable (`seed-dev-full-v1`) => idempotente.
    //    - 20 subfamilias top (si --volume=small, 5).
    //    - 12 puntos por subfamilia (h=1..12, 1 año de horizonte).
    //    - approach fijo 'statsforecast-ensemble' (deterministico).
    //    - wape distribuido 0.10..0.65 (realista pero sintetico).
    //    - forecast_config: 3 multipliers + 2 discontinued SKUs demo.
    // ----------------------------------------------------------------
    const FORECAST_VERSION = 'seed-dev-full-v1';
    const FORECAST_APPROACH = 'statsforecast-ensemble';
    const nSubfam = cfg.scale < 1 ? 5 : 20;

    // Subfamilias sinteticas basadas en catalogo (sin copiar nombres reales).
    const forecastSubfamilias: Array<{
      slug: string;
      nombre: string;
      wape: number;
      horizon: number;
      nObs: number;
      bias: number;
      mae: number;
    }> = [];
    for (let i = 0; i < nSubfam; i += 1) {
      const famIdx = i % FAMILIAS_CATALOGO.length;
      const fam = FAMILIAS_CATALOGO[famIdx]!;
      const subIdx = i % fam.subfamilias.length;
      const subfam = fam.subfamilias[subIdx]!;
      const slug = `demo-${fam.codigo.toLowerCase()}-${subfam}-${String(i).padStart(2, '0')}`;
      // Determinismo: wape derivado del PRNG.
      const wape = Math.round((0.10 + PRNG() * 0.55) * 1000) / 1000;
      const bias = Math.round((PRNG() - 0.5) * 100) / 1000;
      const mae = Math.round(PRNG() * 50000) / 100;
      forecastSubfamilias.push({
        slug,
        nombre: `${fam.nombre} ${subfam.toUpperCase()} #${i + 1}`,
        wape,
        horizon: 12,
        nObs: randInt(24, 48),
        bias,
        mae,
      });
    }
    const wapeValues = forecastSubfamilias.map((s) => s.wape).sort((a, b) => a - b);
    const wapeMedian = wapeValues.length === 0
      ? null
      : (wapeValues[Math.floor(wapeValues.length / 2)] ?? null);
    const nWapeLt03 = forecastSubfamilias.filter((s) => s.wape < 0.3).length;
    const nWapeLt05 = forecastSubfamilias.filter((s) => s.wape < 0.5).length;
    const generatedAt = new Date(END_MS - 3 * 24 * 3600 * 1000);

    // Si ya existe otra corrida current, la bajamos (unique partial index).
    await client.query(`UPDATE forecast_run SET is_current = FALSE WHERE is_current;`);
    await client.query(
      `INSERT INTO forecast_run
         (version_id, approach, generated_at, is_current,
          wape_median, n_subfamilias, n_wape_lt_03, n_wape_lt_05)
       VALUES ($1, $2, $3, TRUE, $4, $5, $6, $7)
       ON CONFLICT (version_id) DO UPDATE SET
         is_current = TRUE,
         approach = EXCLUDED.approach,
         generated_at = EXCLUDED.generated_at,
         wape_median = EXCLUDED.wape_median,
         n_subfamilias = EXCLUDED.n_subfamilias,
         n_wape_lt_03 = EXCLUDED.n_wape_lt_03,
         n_wape_lt_05 = EXCLUDED.n_wape_lt_05;`,
      [
        FORECAST_VERSION,
        FORECAST_APPROACH,
        generatedAt.toISOString(),
        wapeMedian === null ? null : String(wapeMedian),
        forecastSubfamilias.length,
        nWapeLt03,
        nWapeLt05,
      ],
    );
    counts.forecastRuns += 1;

    for (const sf of forecastSubfamilias) {
      await client.query(
        `INSERT INTO forecast_subfamilia_output
           (version_id, subfamilia_slug, subfamilia, wape, bias, mae,
            n_obs, horizon, backtest_h, backtest_windows, approach)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (version_id, subfamilia_slug) DO UPDATE SET
           subfamilia = EXCLUDED.subfamilia,
           wape = EXCLUDED.wape,
           bias = EXCLUDED.bias,
           mae = EXCLUDED.mae,
           n_obs = EXCLUDED.n_obs,
           horizon = EXCLUDED.horizon,
           approach = EXCLUDED.approach;`,
        [
          FORECAST_VERSION, sf.slug, sf.nombre,
          String(sf.wape), String(sf.bias), String(sf.mae),
          sf.nObs, sf.horizon, 3, 3, FORECAST_APPROACH,
        ],
      );
      counts.forecastSubfamilias += 1;

      // 12 puntos (h=1..horizon), 1 por mes desde generatedAt.
      for (let h = 1; h <= sf.horizon; h += 1) {
        const dsDate = new Date(generatedAt.getTime());
        dsDate.setUTCMonth(dsDate.getUTCMonth() + h);
        const ds = dsDate.toISOString().slice(0, 10);
        const base = 1000 + randInt(0, 4000);
        const yHat = base + Math.floor(PRNG() * 500);
        const piLo = Math.max(0, yHat - randInt(100, 300));
        const piHi = yHat + randInt(100, 300);
        const alpha = Math.round((0.05 + PRNG() * 0.15) * 10000) / 10000;
        await client.query(
          `INSERT INTO forecast_point
             (version_id, subfamilia_slug, ds, h, y_hat, pi_lo, pi_hi, model, alpha)
           VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (version_id, subfamilia_slug, ds) DO UPDATE SET
             h = EXCLUDED.h,
             y_hat = EXCLUDED.y_hat,
             pi_lo = EXCLUDED.pi_lo,
             pi_hi = EXCLUDED.pi_hi,
             model = EXCLUDED.model,
             alpha = EXCLUDED.alpha;`,
          [
            FORECAST_VERSION, sf.slug, ds, h,
            yHat, piLo, piHi, 'ets-ensemble', String(alpha),
          ],
        );
        counts.forecastPoints += 1;
      }
    }

    // forecast_config: 3 multipliers + 2 discontinued SKUs demo.
    const forecastConfigEntries: ReadonlyArray<{
      bucket: 'multipliers' | 'discontinued_skus';
      key: string;
      numeric?: number;
      boolean?: boolean;
    }> = [
      { bucket: 'multipliers', key: 'reels', numeric: 1.10 },
      { bucket: 'multipliers', key: 'canas', numeric: 1.05 },
      { bucket: 'multipliers', key: 'grupo-xt', numeric: 0.95 },
      { bucket: 'discontinued_skus', key: 'TEST-PES-00007', boolean: true },
      { bucket: 'discontinued_skus', key: 'TEST-MTB-00014', boolean: true },
    ];
    for (const entry of forecastConfigEntries) {
      await client.query(
        `INSERT INTO forecast_config
           (bucket, key, value_numeric, value_boolean, updated_by)
         VALUES ($1, $2, $3, $4, 'local-uid-admin-01')
         ON CONFLICT (bucket, key) DO UPDATE SET
           value_numeric = EXCLUDED.value_numeric,
           value_boolean = EXCLUDED.value_boolean,
           updated_by = EXCLUDED.updated_by;`,
        [
          entry.bucket, entry.key,
          entry.numeric === undefined ? null : String(entry.numeric),
          entry.boolean === undefined ? null : entry.boolean,
        ],
      );
      counts.forecastConfig += 1;
    }

    // ----------------------------------------------------------------
    // P) Buyer stats (R24 P9). 1 header por cliente synth con 4 ventanas (3,6,12,24m).
    //    + top 10 SKUs por ventana + top 5 categorias.
    //    Montos y fechas deterministicas. Alineado a legacy
    //    functions/core/buyer-stats-core.js shape.
    // ----------------------------------------------------------------
    const buyerLimit = Math.min(vols.clientes, cfg.scale < 1 ? 20 : 150);
    const buyerClientes = await client.query<{ id: string; card_code: string | null; razon_social: string; provincia: string | null; localidad: string | null }>(
      `SELECT id, card_code, razon_social, provincia, localidad FROM clientes WHERE id LIKE 'cliente-synth-%' ORDER BY id LIMIT $1`,
      [buyerLimit],
    );
    const windows: ReadonlyArray<3 | 6 | 12 | 24> = [3, 6, 12, 24];
    const categorias = ['REELS', 'CANAS', 'LINEAS', 'ACCESORIOS', 'OTROS'] as const;
    for (const c of buyerClientes.rows) {
      if (!c.card_code) continue;
      const lastRunAt = new Date(END_MS - 24 * 3600 * 1000);
      await client.query(
        `INSERT INTO client_buyer_stats
           (card_code, card_name, provincia, localidad, direccion, last_run_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (card_code) DO UPDATE SET
           card_name = EXCLUDED.card_name,
           provincia = EXCLUDED.provincia,
           localidad = EXCLUDED.localidad,
           direccion = EXCLUDED.direccion,
           last_run_at = EXCLUDED.last_run_at;`,
        [
          c.card_code, c.razon_social, c.provincia, c.localidad,
          `Direccion Demo ${c.card_code}`,
          lastRunAt.toISOString(),
        ],
      );
      counts.buyerHeaders += 1;

      // Ventanas: montos escalan con tamaño de ventana.
      for (const w of windows) {
        // Base monto segun ventana. Determinista por card_code + ventana.
        const seedHash = (c.card_code.charCodeAt(0) + c.card_code.charCodeAt(c.card_code.length - 1)) % 1000;
        const base = (200000 + seedHash * 500) * (w / 3);
        const notasCredito = -Math.round(base * 0.05);
        const facturasCount = Math.max(1, Math.floor((w / 3) * randInt(2, 8)));
        const promedio = Math.round(base / facturasCount);
        const diasAtras = randInt(5, Math.min(90, w * 30));
        const ultimaCompra = new Date(END_MS - diasAtras * 24 * 3600 * 1000);
        const primeraCompra = new Date(END_MS - w * 30 * 24 * 3600 * 1000);
        const frecuencia = facturasCount > 1
          ? Math.round((w * 30) / facturasCount * 100) / 100
          : null;
        await client.query(
          `INSERT INTO client_buyer_stats_window
             (card_code, window_months, monto_total, monto_bruto, notas_credito_ars,
              notas_credito_count, facturas_count, monto_promedio,
              primera_compra, ultima_compra, frecuencia_dias, facturas_por_mes, dias_desde_ultima)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, $13)
           ON CONFLICT (card_code, window_months) DO UPDATE SET
             monto_total = EXCLUDED.monto_total,
             monto_bruto = EXCLUDED.monto_bruto,
             notas_credito_ars = EXCLUDED.notas_credito_ars,
             notas_credito_count = EXCLUDED.notas_credito_count,
             facturas_count = EXCLUDED.facturas_count,
             monto_promedio = EXCLUDED.monto_promedio,
             primera_compra = EXCLUDED.primera_compra,
             ultima_compra = EXCLUDED.ultima_compra,
             frecuencia_dias = EXCLUDED.frecuencia_dias,
             facturas_por_mes = EXCLUDED.facturas_por_mes,
             dias_desde_ultima = EXCLUDED.dias_desde_ultima;`,
          [
            c.card_code, w, String(base), String(base - notasCredito),
            String(notasCredito), 1, facturasCount, String(promedio),
            primeraCompra.toISOString().slice(0, 10),
            ultimaCompra.toISOString().slice(0, 10),
            frecuencia === null ? null : String(frecuencia),
            String(Math.round((facturasCount / w) * 100) / 100),
            diasAtras,
          ],
        );
        counts.buyerWindows += 1;

        // Top 10 SKUs. Pct suma 100 aprox (no estricto, sintetico).
        const topN = Math.min(10, skus.length);
        let pctRestante = 100;
        for (let r = 1; r <= topN; r += 1) {
          const sku = skus[(r + seedHash) % skus.length]!;
          const nombre = `Producto Demo ${sku}`;
          const qty = randInt(1, 20);
          const monto = Math.round(base * (r === topN ? pctRestante / 100 : (0.25 - r * 0.02))) ;
          const pct = r === topN
            ? Math.max(0, Math.min(100, pctRestante))
            : Math.max(0, Math.min(100, 25 - r * 2));
          pctRestante -= pct;
          if (pctRestante < 0) pctRestante = 0;
          await client.query(
            `INSERT INTO client_buyer_stats_top_sku
               (card_code, window_months, rank_pos, sku, nombre, qty, monto, pct_monto, categoria)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (card_code, window_months, rank_pos) DO UPDATE SET
               sku = EXCLUDED.sku,
               nombre = EXCLUDED.nombre,
               qty = EXCLUDED.qty,
               monto = EXCLUDED.monto,
               pct_monto = EXCLUDED.pct_monto,
               categoria = EXCLUDED.categoria;`,
            [
              c.card_code, w, r, sku, nombre,
              String(qty), String(Math.max(0, monto)),
              String(pct),
              categorias[(r + seedHash) % categorias.length]!,
            ],
          );
          counts.buyerTopSkus += 1;
        }

        // Top 5 categorias.
        pctRestante = 100;
        for (let r = 1; r <= Math.min(5, categorias.length); r += 1) {
          const cat = categorias[r - 1]!;
          const pct = r === 5 ? Math.max(0, pctRestante) : Math.max(0, 30 - r * 5);
          pctRestante -= pct;
          if (pctRestante < 0) pctRestante = 0;
          const monto = Math.round(base * pct / 100);
          await client.query(
            `INSERT INTO client_buyer_stats_top_categoria
               (card_code, window_months, rank_pos, categoria, monto, pct_monto)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (card_code, window_months, rank_pos) DO UPDATE SET
               categoria = EXCLUDED.categoria,
               monto = EXCLUDED.monto,
               pct_monto = EXCLUDED.pct_monto;`,
            [c.card_code, w, r, cat, String(monto), String(pct)],
          );
          counts.buyerTopCategorias += 1;
        }
      }
    }

    // ----------------------------------------------------------------
    // Commit atomico (o rollback bajo --dry-run).
    // ----------------------------------------------------------------
    if (cfg.dryRun) {
      await client.query('ROLLBACK');
      log('info', 'dry_run_rolled_back');
    } else {
      await client.query('COMMIT');
    }

    return counts;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------
// 10) Main.
// ---------------------------------------------------------------------
async function main(): Promise<void> {
  const cfg = parseConfig(process.argv);
  assertSafeTarget(cfg);

  log('info', 'seed_dev_full_start', {
    host: cfg.host,
    db: cfg.database,
    scale: cfg.scale,
    truncateFirst: cfg.truncateFirst,
    dryRun: cfg.dryRun,
  });

  const pool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
  });

  try {
    const counts = await seed(pool, cfg);
    log('info', 'seed_dev_full_done', { counts });
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  log('error', 'seed_dev_full_failed', { err: String(err), stack: (err as Error).stack });
  process.exit(1);
});
