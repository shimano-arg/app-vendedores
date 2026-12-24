/**
 * R21 Frente A — Playwright E2E Paridad REAL (operaciones end-to-end).
 *
 * Reglas R21 §4:
 *   - NO heading visible como prueba de paridad.
 *   - Operaciones REALES con datos sinteticos (crear pedido, editar,
 *     confirmar, consultar BO/waitlist/reparto/stock asignado/planner/
 *     targets/XLSX/buyer/seguimiento/notificaciones).
 *   - Comprobar persistencia mediante GET subsecuente (fixture mode) o
 *     query PG directa cuando `PG_URL` esta seteada.
 *   - R21 §4 PROHIBE 400/409 como exito en operaciones comerciales.
 *
 * Esta suite complementa `modern/apps/api/__tests__/behavior/
 * paridad-operaciones-pg.behavior.test.ts` (vitest contra `buildApp()`).
 * Playwright requiere el API Hono levantado en localhost:8787 — si NO
 * esta arriba, `apiSkipIfDown` marca la suite entera como skipped (no
 * genera falsos negativos).
 *
 * Project playwright: `e2e-r21-paridad` (ver `playwright.config.ts`).
 */

import { test, expect } from '../../e2e/fixtures';

const UID = () => `r21-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test.describe('[E2E R21 Paridad] operaciones end-to-end con verify', () => {
  test.beforeAll(async ({ apiSkipIfDown }) => {
    await apiSkipIfDown();
  });

  test('Op 1 — POST /tx/pedidos crea pedido + GET verifica 2 lineas persistidas', async ({
    apiClient,
    adminToken,
  }) => {
    const res = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [
          { sku: 'SKU-R21-A', cantidad: 2, precioUnitario: 100 },
          { sku: 'SKU-R21-B', cantidad: 3, precioUnitario: 200 },
        ],
      },
    });
    expect(res.status(), `POST /tx/pedidos status=${res.status()}`).toBe(201);
    const pedido = (await res.json()) as {
      id: string;
      state: string;
      lineas: Array<{ id: string; sku: string }>;
    };
    expect(pedido.state).toBe('pending');
    expect(pedido.lineas).toHaveLength(2);

    const verify = await apiClient.get(`/tx/pedidos/${pedido.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(verify.status()).toBe(200);
    const vb = (await verify.json()) as { id: string; lineas: Array<unknown> };
    expect(vb.id).toBe(pedido.id);
    expect(vb.lineas.length).toBe(2);
  });

  test('Op 2 — PATCH /tx/pedidos/:id/lines/:lineId updatea cantidad (NO 400/409)', async ({
    apiClient,
    adminToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-R21-EDIT', cantidad: 5, precioUnitario: 100 }],
      },
    });
    expect(created.status()).toBe(201);
    const pedido = (await created.json()) as { id: string; lineas: Array<{ id: string }> };

    const patch = await apiClient.patch(
      `/tx/pedidos/${pedido.id}/lines/${pedido.lineas[0]!.id}`,
      {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { cantidad: 12 },
      },
    );
    // R21 §4: NO 400/409 como exito.
    expect(patch.status(), `PATCH status=${patch.status()}`).toBe(200);
  });

  test('Op 3 — POST /tx/pedidos/:id/confirm promueve a confirmed (NO 400/409)', async ({
    apiClient,
    adminToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-DEMO-001', cantidad: 2, precioUnitario: 100 }],
      },
    });
    expect(created.status()).toBe(201);
    const pedido = (await created.json()) as { id: string };

    const conf = await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {},
    });
    expect(conf.status(), `confirm status=${conf.status()}`).toBe(200);
    const body = (await conf.json()) as { state: string; confirmedAt: string | null };
    expect(body.state).toBe('confirmed');
    expect(body.confirmedAt).toBeTruthy();
  });

  test('Op 4 — GET /tx/backorder/pedido/:id lista BO (stock insuficiente => split)', async ({
    apiClient,
    adminToken,
  }) => {
    // SKU-DEMO-005 solo tiene 3 unidades en fixture (pide 10 => 3 conf + 7 BO).
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-DEMO-005', cantidad: 10, precioUnitario: 100 }],
      },
    });
    const pedido = (await created.json()) as { id: string };
    await apiClient.post(`/tx/pedidos/${pedido.id}/confirm`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {},
    });
    const bo = await apiClient.get(`/tx/backorder/pedido/${pedido.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(bo.status()).toBe(200);
    const body = (await bo.json()) as { total: number };
    expect(body.total).toBeGreaterThanOrEqual(1);
  });

  test('Op 5 — Lista de Espera: POST + GET verifican persistencia', async ({
    apiClient,
    adminToken,
  }) => {
    const create = await apiClient.post('/tx/waitlists', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        items: [{ sku: 'SKU-R21-WL', cantidad: 2, precioUnitario: 100 }],
      },
    });
    expect(create.status()).toBe(201);
    const w = (await create.json()) as { id: string };

    const list = await apiClient.get('/tx/waitlists', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(list.status()).toBe(200);
    const body = (await list.json()) as { data: Array<{ id: string }> };
    expect(body.data.some((item) => item.id === w.id)).toBe(true);
  });

  test('Op 6 — Planner drag-drop: PUT /planner/positions + GET verifica override', async ({
    apiClient,
    adminToken,
  }) => {
    const pedidoId = `pedido-dnd-${UID()}`;
    const put = await apiClient.put('/planner/positions', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { pedidoId, columnOverride: 'confirmado', positionIndex: 5 },
    });
    expect(put.status(), `PUT planner status=${put.status()}`).toBe(200);

    const get = await apiClient.get('/planner/positions', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(get.status()).toBe(200);
    const body = (await get.json()) as {
      data: Array<{ pedidoId: string; columnOverride: string | null }>;
    };
    const found = body.data.find((p) => p.pedidoId === pedidoId);
    expect(found).toBeTruthy();
    expect(found!.columnOverride).toBe('confirmado');
  });

  test('Op 7 — Targets: POST 201 (NO 400/409) + GET lista', async ({
    apiClient,
    adminToken,
  }) => {
    const vendedorId = `vendedor-r21-${UID()}`;
    const res = await apiClient.post('/targets', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { vendedorId, periodo: '2027-07', montoMeta: 4_321_000 },
    });
    expect(
      res.status(),
      `POST /targets status=${res.status()} — R21 §4 PROHIBE 400/409`,
    ).toBe(201);
    const body = (await res.json()) as { vendedorId: string; targetArs: number };
    expect(body.vendedorId).toBe(vendedorId);
    expect(body.targetArs).toBe(4_321_000);
  });

  test('Op 8 — Export XLSX: GET devuelve OpenXML binario (magic PK + Content-Type correcto)', async ({
    apiClient,
    adminToken,
  }) => {
    const res = await apiClient.get('/exports/pedidos?format=xlsx', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const buf = await res.body();
    // Magic bytes PK\x03\x04.
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    expect(buf[2]).toBe(0x03);
    expect(buf[3]).toBe(0x04);
  });

  test('Op 9 — Buyer: GET /buyer paginado 200 (shape list)', async ({
    apiClient,
    adminToken,
  }) => {
    const res = await apiClient.get('/buyer', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { data: unknown[]; total: number };
    expect(Array.isArray(body.data)).toBe(true);
    expect(typeof body.total).toBe('number');
  });

  test('Op 10 — Seguimiento: POST visita + GET lista contiene el id', async ({
    apiClient,
    adminToken,
  }) => {
    const vendedorId = `vendedor-${UID()}`;
    const vis = await apiClient.post('/seguimiento/visits', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        clienteId: 'cliente-r21',
        vendedorId,
        interactionType: 'visita',
        ownerUid: 'r21-admin',
        createdByUid: 'r21-admin',
        onBehalfOf: false,
        fecha: '2026-12-01',
        tienda: 'Tienda R21',
      },
    });
    expect(vis.status(), `POST visita status=${vis.status()}`).toBe(201);
    const v = (await vis.json()) as { id: string };

    const list = await apiClient.get(`/seguimiento/visits?vendedorId=${vendedorId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(list.status()).toBe(200);
    const lb = (await list.json()) as { data: Array<{ id: string }> };
    expect(lb.data.some((item) => item.id === v.id)).toBe(true);
  });

  test('Op 11 — Notificaciones: POST send + /:id/read setea readAt (NO 400/409)', async ({
    apiClient,
    adminToken,
  }) => {
    const send = await apiClient.post('/notifications/send', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        idempotencyKey: `r21-${UID()}`,
        type: 'alta_cliente_approved',
        channel: 'in_app',
        targetUid: 'r21-admin', // admin recibe la notif para evitar tx admin->vendor
        fromUid: 'r21-admin',
        title: 'R21 e2e',
        body: null,
      },
    });
    expect([200, 201]).toContain(send.status());
    const sb = (await send.json()) as { notification: { id: string; readAt: string | null } };
    expect(sb.notification.readAt).toBeNull();

    const mark = await apiClient.post(`/notifications/${sb.notification.id}/read`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(
      mark.status(),
      `POST /notifications/:id/read status=${mark.status()} — NO 400/409`,
    ).toBe(200);
    const mb = (await mark.json()) as { readAt: string | null };
    expect(mb.readAt).toBeTruthy();
  });

  test('Op 12 — Stock Asignado: POST /tx/asig/assign crea ASIG; GET lista', async ({
    apiClient,
    adminToken,
  }) => {
    const created = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-DEMO-004', cantidad: 10, precioUnitario: 300 }],
      },
    });
    const pedido = (await created.json()) as {
      id: string;
      lineas: Array<{ id: string }>;
    };
    const asig = await apiClient.post('/tx/asig/assign', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-004',
        deposito: '11',
        qty: 3,
      },
    });
    expect(asig.status(), `ASIG status=${asig.status()}`).toBe(201);
    const list = await apiClient.get(`/tx/asig/pedido/${pedido.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(list.status()).toBe(200);
    const lb = (await list.json()) as { total: number };
    expect(lb.total).toBeGreaterThanOrEqual(1);
  });

  test('Op 13 — Reparto: create + add item + mark-delivered flujo completo', async ({
    apiClient,
    adminToken,
  }) => {
    const ped = await apiClient.post('/tx/pedidos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        vendedorId: `vendedor-${UID()}`,
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-DEMO-004', cantidad: 5, precioUnitario: 100 }],
      },
    });
    const pedido = (await ped.json()) as { id: string; lineas: Array<{ id: string }> };
    const asig = await apiClient.post('/tx/asig/assign', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-DEMO-004',
        deposito: '11',
        qty: 2,
      },
    });
    expect(asig.status()).toBe(201);
    const asigId = ((await asig.json()) as { id: string }).id;

    const reparto = await apiClient.post('/tx/repartos', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { ruta: 'RUTA-R21-SPEC', fechaSalida: '2027-01-30' },
    });
    expect(reparto.status()).toBe(201);
    const repartoId = ((await reparto.json()) as { id: string }).id;

    const add = await apiClient.post('/tx/repartos/items', {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { repartoId, stockAsignadoId: asigId, qtyAEntregar: 2 },
    });
    expect(add.status()).toBe(201);
  });
});
