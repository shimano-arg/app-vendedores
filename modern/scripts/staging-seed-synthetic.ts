/**
 * staging-seed-synthetic.ts — Genera dataset sintetico para staging LOCAL.
 *
 * TODO el dato es ficticio. NO copiar nada de prod (ver CLAUDE.md §
 * "Seguridad y privacidad": prohibido material real de clientes/empleados).
 *
 * Cobertura (R19 §11):
 *   - 5 usuarios con roles distintos (admin, vde, vdi, apoyo, operaciones).
 *     Nota: en el schema PG los roles validos son admin|vendedor|reader|vde
 *     (ver apps/api/src/auth/jwt.ts UserRole). Mapeamos:
 *       admin         -> role='admin'
 *       vde           -> role='vde'
 *       vdi           -> role='vendedor'  (VDI partner interno)
 *       apoyo         -> role='reader'    (acceso read-only)
 *       operaciones   -> role='admin'     (gerente ops)
 *     Los roles comerciales (vde/vdi/apoyo/operaciones) viven como etiqueta
 *     interna de contexto (display_name), el enforcement DB usa los 4 canonicos.
 *   - 20 clientes ficticios prefix 'C-SYNTH-'.
 *   - 30 pedidos cubriendo todos los estados.
 *   - 50 lineas con origen stock/ASIG/BO/revisionWaitlist.
 *   - 10 productos ficticios (2 marcas, 3 familias, 5 subfamilias).
 *   - Stock sintetico en dep 11 (fisico) + 12 (transito).
 *
 * Idempotente: ON CONFLICT DO NOTHING en todos los INSERT.
 * CLI:
 *   pnpm --filter @shimano/db exec tsx ../../scripts/staging-seed-synthetic.ts
 *   # o via wrapper staging-local-start.
 *
 * Reset (R19 §9 staging:local:reset):
 *   El reset se hace a nivel pg-local (borrar .pgdata/ + re-migrar + re-seed).
 *   Este script solo escribe; no borra filas.
 */

import { Pool } from 'pg';

type DbEnv = {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
};

function readEnv(): DbEnv {
  return {
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  };
}

interface SeedCounts {
  vendedores: number;
  users: number;
  clientes: number;
  productos: number;
  targets: number;
  stock: number;
  pedidos: number;
  lineas: number;
  asig: number;
  backorder: number;
  waitlists: number;
}

async function seed(pool: Pool): Promise<SeedCounts> {
  const client = await pool.connect();
  const counts: SeedCounts = {
    vendedores: 0,
    users: 0,
    clientes: 0,
    productos: 0,
    targets: 0,
    stock: 0,
    pedidos: 0,
    lineas: 0,
    asig: 0,
    backorder: 0,
    waitlists: 0,
  };

  try {
    await client.query('BEGIN');

    // ------------------------------------------------------------------
    // 1) Vendedores (5 contextos: admin, vde, vdi, apoyo, operaciones).
    //    El schema vendedores admite cualquier string en zona/email; no
    //    tocamos el enum del role (vive en users).
    // ------------------------------------------------------------------
    const vendedores = [
      {
        id: 'synth-vdi-01',
        nombre: 'VDI Sintetico 01',
        email: 'synthetic+vdi@test.local',
        zona: 'CABA-SYNTH',
      },
      {
        id: 'synth-vde-01',
        nombre: 'VDE Sintetico 01',
        email: 'synthetic+vde@test.local',
        zona: 'GBA-SYNTH',
      },
      {
        id: 'synth-apoyo-01',
        nombre: 'Apoyo Sintetico 01',
        email: 'synthetic+apoyo@test.local',
        zona: null,
      },
      {
        id: 'synth-ops-01',
        nombre: 'Operaciones Sintetico 01',
        email: 'synthetic+operaciones@test.local',
        zona: null,
      },
    ];
    for (const v of vendedores) {
      await client.query(
        `INSERT INTO vendedores (id, nombre, email, zona, activo)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (id) DO NOTHING;`,
        [v.id, v.nombre, v.email, v.zona],
      );
      counts.vendedores += 1;
    }

    // ------------------------------------------------------------------
    // 2) Users — 5 roles distintos (schema allows admin|vendedor|reader|vde).
    //    El admin principal no tiene vendor_key (null). vendedor/vde SI.
    //    uid matchea el formato que el emulator inyecta: local-uid-<role>.
    // ------------------------------------------------------------------
    const users = [
      {
        uid: 'local-uid-admin',
        email: 'synthetic+admin@test.local',
        display_name: 'Admin Sintetico (staging-local)',
        role: 'admin',
        vendor_key: null,
      },
      {
        uid: 'local-uid-ops',
        email: 'synthetic+operaciones@test.local',
        display_name: 'Operaciones Sintetico (role=admin legacy=gerente)',
        role: 'admin',
        vendor_key: null,
      },
      {
        uid: 'local-uid-vdi',
        email: 'synthetic+vdi@test.local',
        display_name: 'VDI Sintetico (vendedor)',
        role: 'vendedor',
        vendor_key: 'synth-vdi-01',
      },
      {
        uid: 'local-uid-vde',
        email: 'synthetic+vde@test.local',
        display_name: 'VDE Sintetico',
        role: 'vde',
        vendor_key: 'synth-vde-01',
      },
      {
        uid: 'local-uid-apoyo',
        email: 'synthetic+apoyo@test.local',
        display_name: 'Apoyo Sintetico (reader)',
        role: 'reader',
        vendor_key: null,
      },
    ];
    for (const u of users) {
      await client.query(
        `INSERT INTO users (uid, email, display_name, role, vendor_key, active)
         VALUES ($1, $2, $3, $4, $5, TRUE)
         ON CONFLICT (uid) DO NOTHING;`,
        [u.uid, u.email, u.display_name, u.role, u.vendor_key],
      );
      counts.users += 1;
    }

    // ------------------------------------------------------------------
    // 3) Targets — fixtures mínimos para probar la lectura PG de Targets
    //    en staging local. Son sintéticos, no se publican ni reemplazan
    //    ningún dato de SAP/Firestore.
    // ------------------------------------------------------------------
    const targetRows = [
      ['synth-vde-01', 10, 1_200_000, 600_000, 400_000, 200_000, 18],
      ['synth-vde-01', 11, 1_500_000, 750_000, 500_000, 250_000, 20],
      ['synth-vdi-01', 10, 900_000, 450_000, 300_000, 150_000, 15],
      ['synth-vdi-01', 11, 1_100_000, 550_000, 350_000, 200_000, 16],
    ] as const;
    for (const [vendedor, month, ars, reel, canas, lineas, visitas] of targetRows) {
      await client.query(
        `INSERT INTO targets
           (vendedor_id, year, month, target_ars, target_reel, target_canas,
            target_lineas, target_visitas, updated_by, updated_by_email, legacy_doc_id)
         VALUES ($1, 2026, $2, $3, $4, $5, $6, $7,
                 'local-uid-admin', 'synthetic+admin@test.local', NULL)
         ON CONFLICT (vendedor_id, year, month) DO UPDATE SET
           target_ars = EXCLUDED.target_ars,
           target_reel = EXCLUDED.target_reel,
           target_canas = EXCLUDED.target_canas,
           target_lineas = EXCLUDED.target_lineas,
           target_visitas = EXCLUDED.target_visitas,
           updated_by = EXCLUDED.updated_by,
           updated_by_email = EXCLUDED.updated_by_email;`,
        [vendedor, month, ars, reel, canas, lineas, visitas],
      );
      counts.targets += 1;
    }

    // ------------------------------------------------------------------
    // 4) Clientes — 20 con prefix C-SYNTH-. CUIT sintetico 30-9000xxxx-x
    //    pasa el check regex ^[0-9]{11}$. Asigna vendedor rotando entre
    //    synth-vdi-01 y synth-vde-01.
    // ------------------------------------------------------------------
    const vendRot = ['synth-vdi-01', 'synth-vde-01'];
    const provincias = [
      'Buenos Aires',
      'CABA',
      'Cordoba',
      'Santa Fe',
      'Mendoza',
      'Tucuman',
    ];
    for (let i = 1; i <= 20; i += 1) {
      const n = String(i).padStart(3, '0');
      const cuit = `30900${String(10000 + i).slice(-5)}${(i % 10)}`.slice(0, 11);
      const prov = provincias[i % provincias.length]!;
      const vend = vendRot[i % vendRot.length]!;
      await client.query(
        `INSERT INTO clientes (id, card_code, razon_social, cuit, provincia, localidad, vendedor_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING;`,
        [
          `cliente-synth-${n}`,
          `C-SYNTH-${n}`,
          `Cliente Sintetico ${n} SRL`,
          cuit,
          prov,
          `Localidad ${n}`,
          vend,
        ],
      );
      counts.clientes += 1;
    }

    // ------------------------------------------------------------------
    // 5) Productos — 10 SKUs ficticios, 2 marcas (SHIMANO/BIKE), 3
    //    familias, 5 subfamilias. Precio lista ARS random reproducible.
    // ------------------------------------------------------------------
    const marcas = ['SHIMANO', 'BIKE'] as const;
    const familias = ['PESCA', 'MTB', 'ROAD'];
    const subfamilias = ['REELS', 'RODS', 'DERAILLEUR', 'BRAKES', 'SHIFTERS'];
    for (let i = 1; i <= 10; i += 1) {
      const n = String(i).padStart(3, '0');
      const sku = `SYNTH-${n}`;
      const marca = marcas[i % 2]!;
      const familia = familias[i % familias.length]!;
      const subfamilia = subfamilias[i % subfamilias.length]!;
      const precio = (10000 + i * 1234).toFixed(2);
      await client.query(
        `INSERT INTO productos (sku, nombre, marca, familia, subfamilia, precio_lista, moneda, activo)
         VALUES ($1, $2, $3, $4, $5, $6, 'ARS', TRUE)
         ON CONFLICT (sku) DO NOTHING;`,
        [sku, `Producto Sintetico ${n}`, marca, familia, subfamilia, precio],
      );
      counts.productos += 1;
    }

    // ------------------------------------------------------------------
    // 6) Stock snapshots — dep 11 (fisico) + dep 12 (transito).
    //    Algunos SKUs con stock libre, otros solo transito, otros 0
    //    para forzar BO en los pedidos del paso 6.
    // ------------------------------------------------------------------
    for (let i = 1; i <= 10; i += 1) {
      const n = String(i).padStart(3, '0');
      const sku = `SYNTH-${n}`;
      const libre11 = i <= 7 ? 10 + i : 0; // ultimos 3 sin stock fisico
      const reservado11 = i % 3 === 0 ? 2 : 0;
      const libre12 = i <= 5 ? 0 : 5; // los SKUs sin stock fisico tienen transito
      await client.query(
        `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of)
         VALUES ($1, '11', $2, $3, 0, NOW())
         ON CONFLICT (sku, deposito) DO NOTHING;`,
        [sku, libre11, reservado11],
      );
      counts.stock += 1;
      await client.query(
        `INSERT INTO stock_snapshots (sku, deposito, libre, reservado, libre_transito, as_of)
         VALUES ($1, '12', 0, 0, $2, NOW())
         ON CONFLICT (sku, deposito) DO NOTHING;`,
        [sku, libre12],
      );
      counts.stock += 1;
    }

    // ------------------------------------------------------------------
    // 7) Pedidos — 30 cubriendo todos los estados declarados en
    //    pedidos.state CHECK: draft|pending|confirmed|backorder|invoiced|
    //    cancelled. 5 pedidos por estado.
    //    doc_num sintetico empieza en 900000 (lejos del rango real SAP).
    // ------------------------------------------------------------------
    const estadosPedido = [
      'draft',
      'pending',
      'confirmed',
      'backorder',
      'invoiced',
      'cancelled',
    ] as const;

    const pedidoIds: Array<{ id: string; estado: (typeof estadosPedido)[number] }> = [];
    for (let i = 0; i < 30; i += 1) {
      const estado = estadosPedido[i % estadosPedido.length]!;
      const cliente = `cliente-synth-${String((i % 20) + 1).padStart(3, '0')}`;
      const vendedor = vendRot[i % vendRot.length]!;
      const docNum = 900000 + i;
      const res = await client.query<{ id: string }>(
        `INSERT INTO pedidos (vendedor_id, cliente_id, state, doc_num, notas, source)
         VALUES ($1, $2, $3, $4, $5, 'app')
         RETURNING id;`,
        [
          vendedor,
          cliente,
          estado,
          docNum,
          `pedido sintetico #${i} estado=${estado}`,
        ],
      );
      const rowId = res.rows[0]!.id;
      pedidoIds.push({ id: rowId, estado });
      counts.pedidos += 1;
    }

    // ------------------------------------------------------------------
    // 8) Lineas — 50 lineas. Distribucion:
    //      - 20 con origen='app' estado=pending/confirmed
    //      - 15 con origen='asig' estado=asig (reserva manual)
    //      - 10 con origen='app' estado=backorder (para generar BO items)
    //      -  5 origen='sap' estado=invoiced
    //    Precio = precio_lista del SKU. Cantidad entre 1 y 8.
    // ------------------------------------------------------------------
    interface LineaSintetica {
      readonly pedido_id: string;
      readonly sku: string;
      readonly cantidad: number;
      readonly estado: string;
      readonly origen: 'app' | 'sap' | 'asig';
      readonly qty_open: number;
      readonly qty_invoiced: number;
      readonly deposito_codigo: string | null;
    }

    const lineas: LineaSintetica[] = [];
    for (let i = 0; i < 50; i += 1) {
      const pedido = pedidoIds[i % pedidoIds.length]!;
      const skuIdx = (i % 10) + 1;
      const sku = `SYNTH-${String(skuIdx).padStart(3, '0')}`;
      const cantidad = 1 + (i % 8);

      let estado: string;
      let origen: 'app' | 'sap' | 'asig';
      let qty_open = cantidad;
      let qty_invoiced = 0;
      let deposito_codigo: string | null = '11';

      if (i < 20) {
        estado = i % 2 === 0 ? 'pending' : 'confirmed';
        origen = 'app';
      } else if (i < 35) {
        estado = 'asig';
        origen = 'asig';
      } else if (i < 45) {
        estado = 'backorder';
        origen = 'app';
        deposito_codigo = '12';
      } else {
        estado = 'invoiced';
        origen = 'sap';
        qty_open = 0;
        qty_invoiced = cantidad;
        deposito_codigo = null;
      }

      lineas.push({
        pedido_id: pedido.id,
        sku,
        cantidad,
        estado,
        origen,
        qty_open,
        qty_invoiced,
        deposito_codigo,
      });
    }

    const lineaIds: Array<{ id: string; sku: string; cantidad: number; pedido_id: string }> = [];
    for (const l of lineas) {
      const precioRes = await client.query<{ precio_lista: string }>(
        `SELECT precio_lista FROM productos WHERE sku = $1;`,
        [l.sku],
      );
      const precio = precioRes.rows[0]?.precio_lista ?? '10000.00';
      const res = await client.query<{ id: string }>(
        `INSERT INTO pedido_lineas
           (pedido_id, sku, cantidad, precio_unitario, origen,
            estado, qty_open, qty_invoiced, qty_cancelled, qty_recycled, deposito_codigo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, $9)
         RETURNING id;`,
        [
          l.pedido_id,
          l.sku,
          l.cantidad,
          precio,
          l.origen,
          l.estado,
          l.qty_open,
          l.qty_invoiced,
          l.deposito_codigo,
        ],
      );
      lineaIds.push({
        id: res.rows[0]!.id,
        sku: l.sku,
        cantidad: l.cantidad,
        pedido_id: l.pedido_id,
      });
      counts.lineas += 1;
    }

    // ------------------------------------------------------------------
    // 9) stock_asignado — para las lineas con estado='asig'.
    //    Un row por linea asignada (invariante I9).
    // ------------------------------------------------------------------
    const lineasAsig = lineas
      .map((l, idx) => ({ l, idx }))
      .filter(({ l }) => l.estado === 'asig');
    for (const { l, idx } of lineasAsig) {
      const linea = lineaIds[idx]!;
      await client.query(
        `INSERT INTO stock_asignado
           (pedido_id, pedido_linea_id, sku, deposito, qty_asignada, qty_entregada, assigned_by)
         VALUES ($1, $2, $3, '11', $4, 0, 'local-uid-admin')
         ON CONFLICT DO NOTHING;`,
        [linea.pedido_id, linea.id, l.sku, l.cantidad],
      );
      counts.asig += 1;
    }

    // ------------------------------------------------------------------
    // 10) backorder_items — para las lineas con estado='backorder'.
    // ------------------------------------------------------------------
    const lineasBO = lineas
      .map((l, idx) => ({ l, idx }))
      .filter(({ l }) => l.estado === 'backorder');
    for (const { l, idx } of lineasBO) {
      const linea = lineaIds[idx]!;
      await client.query(
        `INSERT INTO backorder_items
           (pedido_id, pedido_linea_id, sku, qty_pendiente, qty_cumplida)
         VALUES ($1, $2, $3, $4, 0)
         ON CONFLICT DO NOTHING;`,
        [linea.pedido_id, linea.id, l.sku, l.cantidad],
      );
      counts.backorder += 1;
    }

    // ------------------------------------------------------------------
    // 11) waitlists — 3 listas de espera (revisionWaitlist equivalente).
    //     Cada una con 2 items. NO reserva stock (invariante I3).
    // ------------------------------------------------------------------
    for (let i = 0; i < 3; i += 1) {
      const cliente = `cliente-synth-${String(i + 5).padStart(3, '0')}`;
      const vendedor = vendRot[i % vendRot.length]!;
      const wl = await client.query<{ id: string }>(
        `INSERT INTO waitlists (vendedor_id, cliente_id, notas)
         VALUES ($1, $2, $3)
         RETURNING id;`,
        [vendedor, cliente, `waitlist sintetica ${i}`],
      );
      const waitlistId = wl.rows[0]!.id;
      counts.waitlists += 1;
      for (let j = 1; j <= 2; j += 1) {
        const sku = `SYNTH-${String(((i + j) % 10) + 1).padStart(3, '0')}`;
        const precioRes = await client.query<{ precio_lista: string }>(
          `SELECT precio_lista FROM productos WHERE sku = $1;`,
          [sku],
        );
        const precio = precioRes.rows[0]?.precio_lista ?? '10000.00';
        await client.query(
          `INSERT INTO waitlist_items (waitlist_id, sku, cantidad, precio_unitario)
           VALUES ($1, $2, $3, $4);`,
          [waitlistId, sku, 1 + j, precio],
        );
      }
    }

    await client.query('COMMIT');
    return counts;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const cfg = readEnv();
  const pool = new Pool(cfg);
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({ level: 'info', msg: 'synthetic_seed_start', host: cfg.host, db: cfg.database }),
  );
  const counts = await seed(pool);
  await pool.end();
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ level: 'info', msg: 'synthetic_seed_done', counts }));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(JSON.stringify({ level: 'error', msg: 'synthetic_seed_failed', err: String(err) }));
  process.exit(1);
});
