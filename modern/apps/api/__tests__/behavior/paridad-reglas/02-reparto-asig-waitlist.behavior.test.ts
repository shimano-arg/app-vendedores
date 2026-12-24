/**
 * R24 P10.G — Escenarios 16-25: reparto + ASIG + waitlist.
 *
 * Cubre:
 *   #16 Crear waitlist (NO compromete stock).
 *   #17 Materializar waitlist -> pedido pending.
 *   #18 Doble materializacion -> 409 (idempotencia).
 *   #19 Waitlist TTL 7d (source=stock-asignado-batch).
 *   #20 Waitlist 6d NO vence (threshold exacto).
 *   #21 Waitlist source != stock-asignado-batch no vence.
 *   #22 ASIG assign admin-only.
 *   #23 ASIG assign decrementa libre, incrementa reservado.
 *   #24 ASIG assign > libre -> rechaza (InsufficientStock).
 *   #25 Reparto: ASIG -> add item -> mark delivered.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../../../src/app.js';
import { _repos as _txRepos } from '../../../src/routes/transaccional.js';
import {
  TOKENS,
  bearer,
  resetAllRepos,
  seedStock,
  createPedido,
  registrarEscenario,
  type App,
} from './_harness.js';

describe('R24 P10.G — Escenarios 16-25 (reparto + ASIG + waitlist)', () => {
  let app: App;

  beforeEach(() => {
    app = buildApp();
    resetAllRepos();
  });

  it('#16 Crear waitlist (NO compromete stock)', async () => {
    seedStock('SKU-E16', 10);
    const stockBefore = await _txRepos.stockRepo.getLevels('SKU-E16', '11');

    const res = await app.request('/tx/waitlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({
        vendedorId: 'p10g-vendedor',
        clienteId: 'cli-16',
        items: [{ sku: 'SKU-E16', cantidad: 5, precioUnitario: 200 }],
      }),
    });
    expect(res.status).toBe(201);

    // CRITICO: stock NO debe haber cambiado (feedback project_lista_espera_no_compromete).
    const stockAfter = await _txRepos.stockRepo.getLevels('SKU-E16', '11');
    expect(stockAfter!.libre).toBe(stockBefore!.libre);
    expect(stockAfter!.reservado).toBe(stockBefore!.reservado);

    registrarEscenario({
      id: 16,
      nombre: 'Waitlist NO compromete stock',
      status: 'MATCH',
      nota: 'Match regla v974 2026-09-17.',
    });
  });

  it('#17 Materializar waitlist -> pedido pending', async () => {
    const created = await app.request('/tx/waitlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({
        vendedorId: 'p10g-vendedor',
        clienteId: 'cli-17',
        items: [{ sku: 'SKU-E17', cantidad: 3, precioUnitario: 150 }],
      }),
    });
    const { id: waitlistId } = (await created.json()) as { id: string };

    const materialize = await app.request('/tx/waitlists/materialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({ waitlistId }),
    });
    expect(materialize.status).toBe(201);
    const body = (await materialize.json()) as { pedido: { state: string } };
    expect(body.pedido.state).toBe('pending');

    registrarEscenario({ id: 17, nombre: 'Materializar waitlist', status: 'MATCH' });
  });

  it('#18 Doble materializacion -> 409', async () => {
    const created = await app.request('/tx/waitlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({
        vendedorId: 'p10g-vendedor',
        clienteId: 'cli-18',
        items: [{ sku: 'SKU-E18', cantidad: 2, precioUnitario: 100 }],
      }),
    });
    const { id: waitlistId } = (await created.json()) as { id: string };

    const m1 = await app.request('/tx/waitlists/materialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({ waitlistId }),
    });
    expect(m1.status).toBe(201);
    const m2 = await app.request('/tx/waitlists/materialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({ waitlistId }),
    });
    expect(m2.status).toBe(409);

    registrarEscenario({
      id: 18,
      nombre: 'Doble materializacion 409',
      status: 'MATCH',
      nota: 'Atomicidad garantizada por markMaterialized.',
    });
  });

  it('#19 Waitlist TTL 7d (source=stock-asignado-batch) via rule', async () => {
    const { isWaitlistExpired, WAITLIST_TTL_DAYS } = await import(
      '../../../src/rules/waitlist-ttl.js'
    );
    expect(WAITLIST_TTL_DAYS).toBe(7);
    const now = '2026-12-01T00:00:00.000Z';
    const w7 = {
      id: 'w',
      vendedorId: 'v',
      clienteId: 'c',
      source: 'stock-asignado-batch' as const,
      createdAt: new Date(
        Date.parse(now) - 7 * 86_400_000,
      ).toISOString(),
    };
    expect(isWaitlistExpired(w7, now)).toBe(true);
    registrarEscenario({
      id: 19,
      nombre: 'Waitlist TTL=7d',
      status: 'MATCH',
      nota: 'WAITLIST_TTL_DAYS=7 (legacy v1280).',
    });
  });

  it('#20 Waitlist 6d NO vence (threshold estricto)', async () => {
    const { isWaitlistExpired } = await import(
      '../../../src/rules/waitlist-ttl.js'
    );
    const now = '2026-12-01T00:00:00.000Z';
    const w6 = {
      id: 'w',
      vendedorId: 'v',
      clienteId: 'c',
      source: 'stock-asignado-batch' as const,
      createdAt: new Date(
        Date.parse(now) - 6 * 86_400_000,
      ).toISOString(),
    };
    expect(isWaitlistExpired(w6, now)).toBe(false);
    registrarEscenario({ id: 20, nombre: 'Waitlist 6d no vence', status: 'MATCH' });
  });

  it('#21 Waitlist source != stock-asignado-batch no vence', async () => {
    const { isWaitlistExpired } = await import(
      '../../../src/rules/waitlist-ttl.js'
    );
    const now = '2026-12-01T00:00:00.000Z';
    const w = {
      id: 'w',
      vendedorId: 'v',
      clienteId: 'c',
      source: 'crear-manual',
      createdAt: new Date(
        Date.parse(now) - 30 * 86_400_000,
      ).toISOString(),
    };
    expect(isWaitlistExpired(w, now)).toBe(false);
    registrarEscenario({
      id: 21,
      nombre: 'Waitlist source != scope no vence',
      status: 'MATCH',
      nota: 'WAITLIST_TTL_SCOPE_SOURCE=stock-asignado-batch.',
    });
  });

  it('#22 ASIG assign requiere admin', async () => {
    seedStock('SKU-E22', 20);
    const p = await createPedido(app, TOKENS.admin, {
      vendedorId: 'p10g-vendedor',
      clienteId: 'cli-22',
      lineas: [{ sku: 'SKU-E22', cantidad: 5, precioUnitario: 100 }],
    });

    // Vendedor intenta assign -> forbidden.
    const res = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.vendedor) },
      body: JSON.stringify({
        pedidoId: p.id,
        pedidoLineaId: p.lineas[0]!.id,
        sku: 'SKU-E22',
        deposito: '11',
        qty: 3,
      }),
    });
    expect([401, 403]).toContain(res.status);

    registrarEscenario({ id: 22, nombre: 'ASIG admin-only', status: 'MATCH' });
  });

  it('#23 ASIG assign decrementa libre, incrementa reservado', async () => {
    seedStock('SKU-E23', 30);
    const p = await createPedido(app, TOKENS.admin, {
      vendedorId: 'p10g-vendedor',
      clienteId: 'cli-23',
      lineas: [{ sku: 'SKU-E23', cantidad: 10, precioUnitario: 100 }],
    });

    const stockBefore = await _txRepos.stockRepo.getLevels('SKU-E23', '11');

    const res = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        pedidoId: p.id,
        pedidoLineaId: p.lineas[0]!.id,
        sku: 'SKU-E23',
        deposito: '11',
        qty: 5,
      }),
    });
    expect(res.status).toBe(201);

    const stockAfter = await _txRepos.stockRepo.getLevels('SKU-E23', '11');
    expect(stockAfter!.libre).toBe(stockBefore!.libre - 5);
    expect(stockAfter!.reservado).toBe(stockBefore!.reservado + 5);

    registrarEscenario({ id: 23, nombre: 'ASIG mueve libre->reservado', status: 'MATCH' });
  });

  it('#24 ASIG assign > libre -> InsufficientStock', async () => {
    seedStock('SKU-E24', 3);
    const p = await createPedido(app, TOKENS.admin, {
      vendedorId: 'p10g-vendedor',
      clienteId: 'cli-24',
      lineas: [{ sku: 'SKU-E24', cantidad: 10, precioUnitario: 100 }],
    });

    const res = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        pedidoId: p.id,
        pedidoLineaId: p.lineas[0]!.id,
        sku: 'SKU-E24',
        deposito: '11',
        qty: 10,
      }),
    });
    // Puede ser 400/409 segun contract. Legacy: InsufficientStockError.
    expect([400, 409, 422]).toContain(res.status);

    registrarEscenario({
      id: 24,
      nombre: 'ASIG rechaza > stock libre',
      status: 'MATCH',
      nota: 'Guard atomico en assign().',
    });
  });

  it('#25 Reparto E2E: ASIG -> add item -> mark delivered', async () => {
    seedStock('SKU-E25', 30);
    const p = await createPedido(app, TOKENS.admin, {
      vendedorId: 'p10g-vendedor',
      clienteId: 'cli-25',
      lineas: [{ sku: 'SKU-E25', cantidad: 10, precioUnitario: 100 }],
    });

    // 1. ASIG
    const asigRes = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        pedidoId: p.id,
        pedidoLineaId: p.lineas[0]!.id,
        sku: 'SKU-E25',
        deposito: '11',
        qty: 5,
      }),
    });
    expect(asigRes.status).toBe(201);
    const asigId = ((await asigRes.json()) as { id: string }).id;

    // 2. Crear reparto.
    const repRes = await app.request('/tx/repartos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        ruta: 'r-25',
        choferId: 'ch-25',
        fechaSalida: '2026-12-02',
      }),
    });
    expect(repRes.status).toBe(201);
    const repartoId = ((await repRes.json()) as { id: string }).id;

    // 3. Add item.
    const addRes = await app.request('/tx/repartos/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        repartoId,
        stockAsignadoId: asigId,
        qtyAEntregar: 5,
      }),
    });
    expect(addRes.status).toBe(201);
    const itemId = ((await addRes.json()) as { id: string }).id;

    // 4. Mark delivered.
    const mkRes = await app.request('/tx/repartos/items/mark-delivered', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        repartoItemId: itemId,
        qtyEntregada: 5,
      }),
    });
    expect(mkRes.status).toBe(200);

    registrarEscenario({ id: 25, nombre: 'Reparto E2E', status: 'MATCH' });
  });
});
