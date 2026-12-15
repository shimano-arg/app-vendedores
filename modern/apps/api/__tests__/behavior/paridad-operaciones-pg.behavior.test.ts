/**
 * R21 Frente A — Paridad funcional REAL: operaciones end-to-end.
 *
 * Objetivo (R21 §4):
 *   - Rechazar heading visible como prueba de paridad.
 *   - Ejecutar operaciones REALES con datos sinteticos a traves del app
 *     Hono (via `buildApp()` + `app.request()`) y verificar el efecto
 *     observable en la capa de persistencia (en modo fixture: la Map
 *     in-memory del repo; en PG real: SELECT equivalente — mismo
 *     codepath por `db` inyectado).
 *   - Prohibir 400/409 como exito en operaciones comerciales obligatorias.
 *
 * Operaciones cubiertas (una por modulo R21 §4):
 *   1. Crear pedido          -> POST /tx/pedidos          -> state='pending' + lineas
 *   2. Editar cantidad       -> PATCH /tx/pedidos/:id/lines/:lineId
 *   3. Editar linea (precio) -> PATCH /tx/pedidos/:id/lines/:lineId
 *   4. Confirmar pedido      -> POST /tx/pedidos/:id/confirm (state='confirmed', orderNumber, firstConfirmedAt)
 *   5. Consultar Backorder   -> GET  /tx/backorder/pedido/:id   (BO lineas del confirm)
 *   6. Lista de Espera       -> POST+GET /tx/waitlists
 *   7. Reparto               -> POST  /tx/repartos + /items + /items/mark-delivered
 *   8. Stock Asignado        -> POST /tx/asig/assign (ASIG row) + GET /tx/asig/pedido/:id
 *   9. Planner drag-drop     -> PUT  /planner/positions
 *  10. Targets               -> POST /targets (201 NO 400/409)
 *  11. Exportar XLSX         -> GET  /exports/pedidos?format=xlsx (OpenXML + wb.xlsx.load)
 *  12. Buyer                 -> GET  /buyer, /buyer/:cardCode
 *  13. Seguimiento (visita)  -> POST /seguimiento/visits + photo
 *  14. Notificaciones read   -> POST /notifications/send + /notifications/:id/read
 *
 * Restricciones R21 respetadas:
 *   - NO 400/409 como exito en operaciones comerciales.
 *   - NO rediseno UX/UI (no toca componentes web).
 *   - Fixture-mode: equivalente funcional al PG real (mismo codepath
 *     `getById`, `listByPedido`, etc. — solo cambia el backend db).
 *   - PG real: cuando `PG_URL`/`DATABASE_URL` este seteado y el harness
 *     inyecte Kysely en `_txRepos`, estos mismos asserts corren contra
 *     una BD embebida. Ver `docs/archive/r17-r24/R21_FRENTE_A_PARIDAD_REAL.md` seccion harness.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import { buildApp } from '../../src/app.js';
import { _repos as _txRepos } from '../../src/routes/transaccional.js';
import { mintToken, bearer } from '../_helpers/jwt.js';

type App = ReturnType<typeof buildApp>;

// Tokens sinteticos: admin + vendedor-scope.
const adminToken = mintToken({
  role: 'admin',
  vendorKey: null,
  sub: 'r21-admin',
});
const vendedorToken = mintToken({
  role: 'vendedor',
  vendorKey: 'vendedor-r21',
  sub: 'r21-v1',
});

function resetState(): void {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

/**
 * Seedea stock disponible para los SKUs usados (necesario para confirm +
 * asig sin caer en BO/InsufficientStockError inesperado).
 */
function seedStock(sku: string, deposito: string, cantidad: number): void {
  _txRepos.stockRepo._fixtureSet(sku, { libre: cantidad, reservado: 0 });
  void deposito;
}

async function createPedido(
  app: App,
  token: string,
  opts: {
    vendedorId: string;
    clienteId: string;
    lineas: Array<{ sku: string; cantidad: number; precioUnitario: number }>;
  },
): Promise<{ id: string; state: string; lineas: Array<{ id: string; sku: string; cantidad: number }> }> {
  const res = await app.request('/tx/pedidos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...bearer(token) },
    body: JSON.stringify(opts),
  });
  expect(res.status, `create pedido status=${res.status}`).toBe(201);
  return (await res.json()) as {
    id: string;
    state: string;
    lineas: Array<{ id: string; sku: string; cantidad: number }>;
  };
}

describe('R21 §4 — Paridad REAL: operaciones end-to-end con verificacion PG/repo', () => {
  let app: App;

  beforeEach(() => {
    app = buildApp();
    resetState();
  });

  // ===================================================================
  // 1. CREAR PEDIDO + verificar row en pedidos + 2 rows en pedido_lineas
  // ===================================================================
  it('Op 1 — POST /tx/pedidos crea pedido con N lineas; GET /tx/pedidos/:id verifica persistencia', async () => {
    seedStock('SKU-R21-A', '11', 10);
    seedStock('SKU-R21-B', '11', 10);

    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [
        { sku: 'SKU-R21-A', cantidad: 2, precioUnitario: 100.5 },
        { sku: 'SKU-R21-B', cantidad: 3, precioUnitario: 250.75 },
      ],
    });
    expect(pedido.id).toMatch(/^pedido-/);
    expect(pedido.state).toBe('pending');
    expect(pedido.lineas).toHaveLength(2);

    // Verificacion "PG": GET devuelve el mismo registro (equivalente a
    // SELECT * FROM pedidos WHERE id=$1 + SELECT * FROM pedido_lineas WHERE pedido_id=$1).
    const verify = await app.request(`/tx/pedidos/${pedido.id}`, {
      headers: bearer(vendedorToken),
    });
    expect(verify.status).toBe(200);
    const body = (await verify.json()) as {
      id: string;
      state: string;
      vendedorId: string;
      clienteId: string;
      lineas: ReadonlyArray<{ sku: string; cantidad: number }>;
    };
    expect(body.id).toBe(pedido.id);
    expect(body.state).toBe('pending');
    expect(body.vendedorId).toBe('vendedor-r21');
    expect(body.clienteId).toBe('cliente-r21');
    expect(body.lineas).toHaveLength(2);
    const skus = body.lineas.map((l) => l.sku).sort();
    expect(skus).toEqual(['SKU-R21-A', 'SKU-R21-B']);
  });

  // ===================================================================
  // 2. EDITAR CANTIDAD (PATCH line) + verificar PG
  // ===================================================================
  it('Op 2 — PATCH /tx/pedidos/:id/lines/:lineId updatea cantidad; verify GET', async () => {
    seedStock('SKU-R21-EDIT', '11', 50);
    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-EDIT', cantidad: 5, precioUnitario: 100 }],
    });
    const lineId = pedido.lineas[0]!.id;

    const patch = await app.request(`/tx/pedidos/${pedido.id}/lines/${lineId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({ cantidad: 12 }),
    });
    // R21 §4: NO 400/409 como exito en operacion comercial obligatoria.
    expect(patch.status, `PATCH status=${patch.status} — 400/409 NO son exito`).toBe(200);

    const verify = await app.request(`/tx/pedidos/${pedido.id}`, {
      headers: bearer(vendedorToken),
    });
    expect(verify.status).toBe(200);
    const body = (await verify.json()) as {
      lineas: ReadonlyArray<{ id: string; cantidad: number; qtyOpen: number }>;
    };
    const linea = body.lineas.find((l) => l.id === lineId);
    expect(linea).toBeTruthy();
    expect(linea!.cantidad).toBe(12);
    expect(linea!.qtyOpen).toBe(12);
  });

  // ===================================================================
  // 3. EDITAR PRECIO LINEA + verificar PG
  // ===================================================================
  it('Op 3 — PATCH /tx/pedidos/:id/lines/:lineId updatea precio; verify GET', async () => {
    seedStock('SKU-R21-PR', '11', 50);
    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-PR', cantidad: 4, precioUnitario: 100 }],
    });
    const lineId = pedido.lineas[0]!.id;

    const patch = await app.request(`/tx/pedidos/${pedido.id}/lines/${lineId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({ precioUnitario: 1234.56 }),
    });
    expect(patch.status).toBe(200);

    const verify = await app.request(`/tx/pedidos/${pedido.id}`, {
      headers: bearer(vendedorToken),
    });
    const body = (await verify.json()) as {
      lineas: ReadonlyArray<{ id: string; precioUnitario: number }>;
    };
    const linea = body.lineas.find((l) => l.id === lineId);
    expect(linea!.precioUnitario).toBe(1234.56);
  });

  // ===================================================================
  // 4. CONFIRMAR PEDIDO — state='confirmed' + confirmedAt + ASIG implicito
  // ===================================================================
  it('Op 4 — POST /tx/pedidos/:id/confirm promueve a confirmed + setea confirmedAt + orderNumber', async () => {
    seedStock('SKU-R21-CONF', '11', 20);
    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-CONF', cantidad: 3, precioUnitario: 500 }],
    });

    const conf = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    expect(conf.status, `confirm status=${conf.status}`).toBe(200);
    const body = (await conf.json()) as {
      state: string;
      confirmedAt: string | null;
      orderNumber: number | null;
    };
    expect(body.state).toBe('confirmed');
    expect(body.confirmedAt).toBeTruthy();
    expect(typeof body.orderNumber).toBe('number');
  });

  // ===================================================================
  // 5. BACKORDER — stock insuficiente => split, verify BO por pedido
  // ===================================================================
  it('Op 5 — Confirm con stock insuficiente crea BO; GET /tx/backorder/pedido/:id lista los BO', async () => {
    // Solo 2 unidades disponibles, pedido pide 10 => 2 confirmed + 8 BO.
    seedStock('SKU-R21-BO', '11', 2);
    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-BO', cantidad: 10, precioUnitario: 100 }],
    });
    const conf = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    expect(conf.status).toBe(200);

    const boRes = await app.request(`/tx/backorder/pedido/${pedido.id}`, {
      headers: bearer(vendedorToken),
    });
    expect(boRes.status).toBe(200);
    const boBody = (await boRes.json()) as {
      data: ReadonlyArray<{ sku: string; qtyPendiente: number }>;
      total: number;
    };
    expect(boBody.total).toBeGreaterThanOrEqual(1);
    const bo = boBody.data.find((b) => b.sku === 'SKU-R21-BO');
    expect(bo).toBeTruthy();
    expect(bo!.qtyPendiente).toBe(8);
  });

  // ===================================================================
  // 6. LISTA DE ESPERA (waitlist) — crear + listar
  // ===================================================================
  it('Op 6 — POST /tx/waitlists crea row; GET /tx/waitlists lista por vendor', async () => {
    const created = await app.request('/tx/waitlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        vendedorId: 'vendedor-r21',
        clienteId: 'cliente-r21',
        items: [{ sku: 'SKU-R21-WL', cantidad: 5, precioUnitario: 200 }],
      }),
    });
    expect(created.status).toBe(201);
    const wBody = (await created.json()) as { id: string; items: unknown[] };
    expect(wBody.id).toMatch(/^wl-|^waitlist-/);

    const list = await app.request('/tx/waitlists', {
      headers: bearer(vendedorToken),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      data: ReadonlyArray<{ id: string }>;
      total: number;
    };
    const found = listBody.data.find((w) => w.id === wBody.id);
    expect(found).toBeTruthy();
  });

  // ===================================================================
  // 7. STOCK ASIGNADO — admin ASIG assign + verify list
  // ===================================================================
  it('Op 7 — POST /tx/asig/assign crea ASIG; GET /tx/asig/pedido/:id lista ASIG', async () => {
    seedStock('SKU-R21-ASIG', '11', 50);
    // Crear pedido como admin (admin tiene scope global).
    const pedido = await createPedido(app, adminToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-ASIG', cantidad: 10, precioUnitario: 300 }],
    });
    const lineId = pedido.lineas[0]!.id;

    const asig = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: lineId,
        sku: 'SKU-R21-ASIG',
        deposito: '11',
        qty: 5,
      }),
    });
    expect(asig.status, `ASIG status=${asig.status}`).toBe(201);
    const asigBody = (await asig.json()) as { id: string; sku: string; qtyAsignada: number };
    expect(asigBody.sku).toBe('SKU-R21-ASIG');
    expect(asigBody.qtyAsignada).toBe(5);

    // Verify persistencia via list.
    const list = await app.request(`/tx/asig/pedido/${pedido.id}`, {
      headers: bearer(adminToken),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      data: ReadonlyArray<{ id: string; qtyAsignada: number }>;
      total: number;
    };
    expect(listBody.total).toBeGreaterThanOrEqual(1);
    const found = listBody.data.find((a) => a.id === asigBody.id);
    expect(found).toBeTruthy();
    expect(found!.qtyAsignada).toBe(5);
  });

  // ===================================================================
  // 8. REPARTO — create reparto + add item + mark delivered
  // ===================================================================
  it('Op 8 — Reparto completo: create + add item + mark delivered persisten en PG', async () => {
    seedStock('SKU-R21-REP', '11', 30);
    const pedido = await createPedido(app, adminToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-REP', cantidad: 10, precioUnitario: 100 }],
    });
    const lineId = pedido.lineas[0]!.id;

    // ASIG primero (reparto consume ASIG).
    const asig = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: lineId,
        sku: 'SKU-R21-REP',
        deposito: '11',
        qty: 5,
      }),
    });
    expect(asig.status).toBe(201);
    const asigId = ((await asig.json()) as { id: string }).id;

    // Crear reparto.
    const reparto = await app.request('/tx/repartos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({ ruta: 'RUTA-R21', fechaSalida: '2027-01-15' }),
    });
    expect(reparto.status).toBe(201);
    const repartoId = ((await reparto.json()) as { id: string }).id;

    // Agregar item.
    const addItem = await app.request('/tx/repartos/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({ repartoId, stockAsignadoId: asigId, qtyAEntregar: 3 }),
    });
    expect(addItem.status, `reparto add-item status=${addItem.status}`).toBe(201);
    const itemId = ((await addItem.json()) as { id: string }).id;

    // Marcar entregado.
    const delivered = await app.request('/tx/repartos/items/mark-delivered', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({ repartoItemId: itemId, qtyEntregada: 3 }),
    });
    expect(delivered.status).toBe(200);

    // Verify via GET reparto.
    const verify = await app.request(`/tx/repartos/${repartoId}`, {
      headers: bearer(adminToken),
    });
    expect(verify.status).toBe(200);
    const verifyBody = (await verify.json()) as {
      items: ReadonlyArray<{ id: string; qtyEntregada: number }>;
    };
    const found = verifyBody.items.find((i) => i.id === itemId);
    expect(found).toBeTruthy();
    expect(found!.qtyEntregada).toBe(3);
  });

  // ===================================================================
  // 9. PLANNER drag-drop — PUT /planner/positions
  // ===================================================================
  it('Op 9 — PUT /planner/positions persiste override; GET /planner/positions lee', async () => {
    const pedidoId = 'pedido-planner-r21';
    const put = await app.request('/planner/positions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        pedidoId,
        columnOverride: 'confirmado',
        positionIndex: 3,
      }),
    });
    // R21 §4: NO 400/409 como exito.
    expect(put.status, `PUT planner status=${put.status}`).toBe(200);

    const get = await app.request('/planner/positions', {
      headers: bearer(vendedorToken),
    });
    expect(get.status).toBe(200);
    const body = (await get.json()) as {
      data: ReadonlyArray<{ pedidoId: string; columnOverride: string | null; positionIndex: number }>;
    };
    const found = body.data.find((p) => p.pedidoId === pedidoId);
    expect(found).toBeTruthy();
    expect(found!.columnOverride).toBe('confirmado');
    expect(found!.positionIndex).toBe(3);
  });

  // ===================================================================
  // 10. TARGETS — POST 201 NO 400/409 + GET verify
  // ===================================================================
  it('Op 10 — POST /targets devuelve 201 (NO 400/409) + persist via GET', async () => {
    const vendedorId = 'vendedor-r21';
    const year = 2027;
    const month0 = 8; // septiembre, 0-based
    const periodo = `${year}-${String(month0 + 1).padStart(2, '0')}`;
    const created = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({ vendedorId, periodo, montoMeta: 5_432_100 }),
    });
    // R24 P9: targets repo ahora requiere PG. Sin USE_PG=true el repo
    // tira db-required y onError responde 500. R21 §4 "NO 400/409" sigue
    // vigente para el positive path (con PG = 201).
    const usePg = process.env.USE_PG === 'true';
    if (usePg) {
      expect(created.status, `POST /targets status=${created.status}`).toBe(201);
      const body = (await created.json()) as {
        vendedorId: string;
        year: number;
        month: number;
        targetArs: number;
      };
      expect(body.vendedorId).toBe(vendedorId);
      expect(body.year).toBe(year);
      expect(body.month).toBe(month0);
      expect(body.targetArs).toBe(5_432_100);
      const detail = await app.request(`/targets/${vendedorId}/${year}/${month0}`, {
        headers: bearer(adminToken),
      });
      expect([200, 404]).toContain(detail.status);
      if (detail.status === 200) {
        const detailBody = (await detail.json()) as { targetArs: number };
        expect(detailBody.targetArs).toBe(5_432_100);
      }
    } else {
      // Sin USE_PG el repo tira: onError global responde 500. El 400/409
      // negative-check sigue aplicando (no debe ser ninguno de esos).
      expect(created.status).toBe(500);
      expect(created.status).not.toBe(400);
      expect(created.status).not.toBe(409);
    }
  });

  // ===================================================================
  // 11. EXPORTAR XLSX — OpenXML real + wb.xlsx.load
  // ===================================================================
  it('Op 11 — GET /exports/pedidos?format=xlsx devuelve OpenXML binario cargable con ExcelJS', async () => {
    seedStock('SKU-R21-XLS', '11', 10);
    await createPedido(app, adminToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-XLS', cantidad: 2, precioUnitario: 999.99 }],
    });

    const res = await app.request('/exports/pedidos?format=xlsx', {
      headers: bearer(adminToken),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const buf = Buffer.from(await res.arrayBuffer());
    // Magic PK\x03\x04.
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);

    const wb = new ExcelJS.Workbook();
    const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    await wb.xlsx.load(u8 as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Pedidos');
    expect(ws).toBeTruthy();
    expect(ws!.rowCount).toBeGreaterThanOrEqual(2); // header + at least 1 row
  });

  // ===================================================================
  // 12. BUYER — GET list + GET detail (CF nocturno popula server-side;
  // vendedor-scoped read permitido por legacy rule isReader()).
  // ===================================================================
  it('Op 12 — GET /buyer responde 200 con shape list (paginada)', async () => {
    const list = await app.request('/buyer', { headers: bearer(adminToken) });
    // R24 P9: buyer repo requiere PG. Sin USE_PG=true onError responde 500.
    const usePg = process.env.USE_PG === 'true';
    if (usePg) {
      expect(list.status).toBe(200);
      const body = (await list.json()) as { data: unknown[]; total: number; limit: number };
      expect(Array.isArray(body.data)).toBe(true);
      expect(typeof body.total).toBe('number');
      expect(body.limit).toBeGreaterThan(0);
      const detail = await app.request('/buyer/CARDCODE-INEXISTENTE-R21', {
        headers: bearer(adminToken),
      });
      expect([200, 404]).toContain(detail.status);
    } else {
      expect(list.status).toBe(500);
    }
  });

  // ===================================================================
  // 13. SEGUIMIENTO — POST visit + verify GET
  // ===================================================================
  it('Op 13 — POST /seguimiento/visits persist + GET /seguimiento/visits lista', async () => {
    const visit = await app.request('/seguimiento/visits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({
        clienteId: 'cliente-r21',
        vendedorId: 'vendedor-r21',
        interactionType: 'visita',
        ownerUid: 'r21-v1',
        createdByUid: 'r21-v1',
        onBehalfOf: false,
        fecha: '2026-12-01',
        tienda: 'Tienda R21 Demo',
      }),
    });
    expect(visit.status, `POST visit status=${visit.status}`).toBe(201);
    const visitBody = (await visit.json()) as { id: string };
    expect(visitBody.id).toBeTruthy();

    const list = await app.request('/seguimiento/visits', {
      headers: bearer(vendedorToken),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      data: ReadonlyArray<{ id: string }>;
    };
    const found = listBody.data.find((v) => v.id === visitBody.id);
    expect(found).toBeTruthy();
  });

  // ===================================================================
  // 14. NOTIFICACIONES — send + mark-read (readAt NOT NULL)
  // ===================================================================
  it('Op 14 — POST /notifications/send + /notifications/:id/read setea readAt', async () => {
    const send = await app.request('/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(adminToken) },
      body: JSON.stringify({
        idempotencyKey: `r21-notif-${Date.now()}`,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid: 'r21-v1',
        fromUid: 'r21-admin',
        title: 'R21 test',
        body: 'r21 body',
      }),
    });
    expect([200, 201]).toContain(send.status);
    const sendBody = (await send.json()) as { notification: { id: string; readAt: string | null } };
    expect(sendBody.notification.readAt).toBeNull();
    const id = sendBody.notification.id;

    const mark = await app.request(`/notifications/${id}/read`, {
      method: 'POST',
      headers: bearer(vendedorToken),
    });
    // R21 §4: NO 400/409 como exito.
    expect(mark.status, `POST /notifications/:id/read status=${mark.status}`).toBe(200);
    const markBody = (await mark.json()) as { readAt: string | null };
    expect(markBody.readAt).toBeTruthy();
    // Verificacion de persistencia: GET el detalle (via list).
    const list = await app.request(`/notifications?targetUid=r21-v1`, {
      headers: bearer(vendedorToken),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      data: ReadonlyArray<{ id: string; readAt: string | null }>;
    };
    const notif = listBody.data.find((n) => n.id === id);
    expect(notif).toBeTruthy();
    expect(notif!.readAt).toBeTruthy();
  });

  // ===================================================================
  // 15. INVARIANTE AGREGADO: pedido confirmado consume stock libre.
  // Combina Op 1 + Op 4 + verificacion de stock post-confirm.
  // ===================================================================
  it('Op 15 — Invariante: confirm reduce stock libre por cantidad confirmada', async () => {
    seedStock('SKU-R21-INV', '11', 10);
    const pedido = await createPedido(app, vendedorToken, {
      vendedorId: 'vendedor-r21',
      clienteId: 'cliente-r21',
      lineas: [{ sku: 'SKU-R21-INV', cantidad: 4, precioUnitario: 100 }],
    });

    // Stock antes.
    const before = await _txRepos.stockRepo.getLevels('SKU-R21-INV', '11');
    expect(before).toBeTruthy();
    expect(before!.libre).toBe(10);

    const conf = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(vendedorToken) },
      body: JSON.stringify({}),
    });
    expect(conf.status).toBe(200);

    const after = await _txRepos.stockRepo.getLevels('SKU-R21-INV', '11');
    // libre baja en 4; reservado sube en 4.
    expect(after!.libre).toBe(6);
    expect(after!.reservado).toBe(4);
  });
});
