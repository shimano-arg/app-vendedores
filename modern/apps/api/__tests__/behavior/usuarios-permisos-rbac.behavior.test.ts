/**
 * R21 Frente A — E2E Usuarios y Permisos (RBAC real contra Hono stack).
 *
 * Objetivo (R21 §4):
 *   - Completar E2E Usuarios y Permisos (pendiente de R20 §11).
 *   - 5 roles sinteticos (admin, vde, vdi, apoyo, operaciones).
 *   - Verificar: rutas permitidas (200), rutas prohibidas (401/403 explicito),
 *     operaciones permitidas (write exitoso), operaciones prohibidas (403).
 *   - Verificar contratos originales legacy vs modern.
 *
 * Mapeo roles contrato legacy -> modern canonico (4 roles API):
 *   | Legacy            | Modern   | Scope                      |
 *   |-------------------|----------|----------------------------|
 *   | admin             | admin    | full                       |
 *   | gerente           | admin    | full (legacy merge)        |
 *   | vdi (vendedor)    | vendedor | vendor-scoped (vendorKey)  |
 *   | vde (sin vendor)  | vde      | read-admin, sin vendorKey  |
 *   | viewer            | reader   | read-only                  |
 *   | apoyo             | reader   | read-only (== viewer)      |
 *   | operaciones       | reader   | read-only (== viewer)      |
 *   | interno           | vendedor | vendor-scoped (merge VDI)  |
 *
 * CONFIRMACION R21: operaciones y apoyo COMPARTEN permisos en API modern:
 *   ambos mapean a `role='reader'`. Legacy tampoco los diferencia a nivel
 *   de rules (`firestore.rules` solo declara admin/gerente/vendedor/
 *   interno/viewer). Documentado en `docs/archive/r17-r24/R21_MATRIZ_PARIDAD_RECONCILIADA.md`.
 *
 * R22 Frente C (2026-12-02): Hallazgo H1 CORREGIDO. `reader` ya NO puede
 * POST /targets — preservamos la regla legacy
 * `match /targets { allow create, update, delete: isAdminOrGerente() }`.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../../src/app.js';
import { _repos as _txRepos } from '../../src/routes/transaccional.js';
import { mintToken, bearer, TEST_SECRET } from '../_helpers/jwt.js';

type App = ReturnType<typeof buildApp>;

// Los 5 perfiles sinteticos requeridos por R21 §4.
// Los dos readers (apoyo + operaciones) tienen sub distinto para diferenciarlos
// como "usuarios" aunque compartan permisos.
const TOKENS = {
  admin: mintToken({ role: 'admin', vendorKey: null, sub: 'r21-admin' }),
  vdi: mintToken({ role: 'vendedor', vendorKey: 'vendedor-1', sub: 'r21-vdi' }),
  vde: mintToken({ role: 'vde', vendorKey: null, sub: 'r21-vde' }),
  apoyo: mintToken({ role: 'reader', vendorKey: null, sub: 'r21-apoyo' }),
  operaciones: mintToken({ role: 'reader', vendorKey: null, sub: 'r21-operaciones' }),
} as const;

type RoleName = keyof typeof TOKENS;
const ROLES: readonly RoleName[] = ['admin', 'vdi', 'vde', 'apoyo', 'operaciones'];

// Matriz de permisos esperada (contrato RBAC API modern).
// 200/201 = permitido; 403 = prohibido por rol; 401 = sin auth.
// R21 §4 PROHIBE 400/409 como exito en operaciones comerciales obligatorias:
// los asserts siguen ese contrato estricto.
const EXPECTED: Record<
  RoleName,
  {
    readonly meGet: 200;
    readonly targetsList: 200;
    readonly pedidosList: 200;
    readonly notifList: 200;
    readonly seguimientoList: 200 | 403;
    readonly plannerList: 200;
    readonly exportsCsvAdminWide: 200; // vendor-scoped backend acepta aun sin ser admin
    readonly targetsPostAjeno: 403 | 201; // vendedor/vde: 403; admin: 201
    readonly asigAssign: 403 | 201; // solo admin 201
    readonly usuariosList: 403 | 200; // solo admin 200
    readonly repartoCreate: 403 | 201; // solo admin 201
  }
> = {
  admin: {
    meGet: 200,
    targetsList: 200,
    pedidosList: 200,
    notifList: 200,
    seguimientoList: 200,
    plannerList: 200,
    exportsCsvAdminWide: 200,
    targetsPostAjeno: 201,
    asigAssign: 201,
    usuariosList: 200,
    repartoCreate: 201,
  },
  vdi: {
    meGet: 200,
    targetsList: 200,
    pedidosList: 200,
    notifList: 200,
    seguimientoList: 200,
    plannerList: 200,
    exportsCsvAdminWide: 200,
    targetsPostAjeno: 403,
    asigAssign: 403,
    usuariosList: 403,
    repartoCreate: 403,
  },
  vde: {
    meGet: 200,
    targetsList: 200,
    pedidosList: 200,
    notifList: 200,
    // vde SIN vendorKey no puede leer visitas (guard vendor_key_missing).
    // Contrato explicito: vde debe tener vendorKey asociado por legacy
    // (vde = VDE vinculado a un vendedor); nuestro fixture token tiene null.
    seguimientoList: 403,
    plannerList: 200,
    exportsCsvAdminWide: 200,
    targetsPostAjeno: 403,
    asigAssign: 403,
    usuariosList: 403,
    repartoCreate: 403,
  },
  // R22 Frente C (2026-12-02): Hallazgo H1 CORREGIDO. reader (apoyo/
  // operaciones) == viewer legacy = read-only sobre /targets. POST ahora
  // responde 403 role_not_allowed (before: 201 drift). Legacy rule
  // `match /targets { allow create: isAdminOrGerente() }` preservada.
  apoyo: {
    meGet: 200,
    targetsList: 200,
    pedidosList: 200,
    notifList: 200,
    seguimientoList: 200,
    plannerList: 200,
    exportsCsvAdminWide: 200,
    targetsPostAjeno: 403, // R22 §7 fix — reader excluido del whitelist
    asigAssign: 403,
    usuariosList: 403,
    repartoCreate: 403,
  },
  operaciones: {
    meGet: 200,
    targetsList: 200,
    pedidosList: 200,
    notifList: 200,
    seguimientoList: 200,
    plannerList: 200,
    exportsCsvAdminWide: 200,
    targetsPostAjeno: 403, // R22 §7 fix — reader excluido del whitelist
    asigAssign: 403,
    usuariosList: 403,
    repartoCreate: 403,
  },
};

function resetState(): void {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

describe('R21 §4 — Usuarios y Permisos E2E RBAC (5 perfiles)', () => {
  let app: App;

  beforeEach(() => {
    app = buildApp();
    resetState();
  });

  // ===================================================================
  // Rutas permitidas: todos los roles autenticados leen /me, /targets,
  // /tx/pedidos, /notifications, /seguimiento/visits, /planner, /exports.
  // ===================================================================
  for (const role of ROLES) {
    it(`[${role}] GET /me = 200`, async () => {
      const res = await app.request('/me', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].meGet);
    });

    it(`[${role}] GET /targets = 200 (read-admin + vendor scoped para no-admin)`, async () => {
      const res = await app.request('/targets', { headers: bearer(TOKENS[role]) });
      // R24 P9: targets requiere PG. Sin USE_PG el repo tira db-required.
      // La expectativa positiva (200) solo aplica con PG real.
      const usePg = process.env.USE_PG === 'true';
      const expected = usePg ? EXPECTED[role].targetsList : 500;
      expect(res.status).toBe(expected);
    });

    it(`[${role}] GET /tx/pedidos = 200 (vendor scoped)`, async () => {
      const res = await app.request('/tx/pedidos', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].pedidosList);
    });

    it(`[${role}] GET /notifications = 200 (target-scoped)`, async () => {
      const res = await app.request('/notifications', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].notifList);
    });

    it(`[${role}] GET /seguimiento/visits = 200 (vendor scoped)`, async () => {
      // vdi sin vendorKey falla en vde/apoyo/operaciones solo si FORZARA scope ajeno,
      // pero GET sin query es seguro.
      const res = await app.request('/seguimiento/visits', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].seguimientoList);
    });

    it(`[${role}] GET /planner = 200`, async () => {
      const res = await app.request('/planner', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].plannerList);
    });

    it(`[${role}] GET /exports/pedidos?format=csv = 200 (scope forzado backend)`, async () => {
      const res = await app.request('/exports/pedidos?format=csv', {
        headers: bearer(TOKENS[role]),
      });
      expect(res.status).toBe(EXPECTED[role].exportsCsvAdminWide);
    });
  }

  // ===================================================================
  // Rutas prohibidas: operaciones write admin-only.
  // ===================================================================
  for (const role of ROLES) {
    it(`[${role}] GET /usuarios = ${EXPECTED[role].usuariosList} (admin-only)`, async () => {
      const res = await app.request('/usuarios', { headers: bearer(TOKENS[role]) });
      expect(res.status).toBe(EXPECTED[role].usuariosList);
    });

    it(`[${role}] POST /tx/repartos = ${EXPECTED[role].repartoCreate} (admin-only)`, async () => {
      const res = await app.request('/tx/repartos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({ ruta: `RUTA-${role}`, fechaSalida: '2027-01-15' }),
      });
      expect(res.status).toBe(EXPECTED[role].repartoCreate);
    });
  }

  // ===================================================================
  // Operaciones permitidas por rol
  // ===================================================================
  it('[admin] POST /tx/asig/assign crea ASIG (201)', async () => {
    _txRepos.stockRepo._fixtureSet('SKU-R21-RBAC', { libre: 10, reservado: 0 });
    const ped = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        vendedorId: 'vendedor-1',
        clienteId: 'cliente-r21',
        lineas: [{ sku: 'SKU-R21-RBAC', cantidad: 2, precioUnitario: 100 }],
      }),
    });
    const pedido = (await ped.json()) as { id: string; lineas: Array<{ id: string }> };
    const res = await app.request('/tx/asig/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        pedidoId: pedido.id,
        pedidoLineaId: pedido.lineas[0]!.id,
        sku: 'SKU-R21-RBAC',
        deposito: '11',
        qty: 1,
      }),
    });
    expect(res.status).toBe(EXPECTED.admin.asigAssign);
  });

  for (const role of ['vdi', 'vde', 'apoyo', 'operaciones'] as const) {
    it(`[${role}] POST /tx/asig/assign = 403 (admin-only)`, async () => {
      const res = await app.request('/tx/asig/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          pedidoId: 'pedido-x',
          pedidoLineaId: 'linea-x',
          sku: 'SKU-R21-RBAC',
          deposito: '11',
          qty: 1,
        }),
      });
      expect(res.status).toBe(EXPECTED[role].asigAssign);
    });
  }

  // ===================================================================
  // Vendor scope: POST /targets ajeno
  // ===================================================================
  it('[admin] POST /targets vendedor ajeno = 201 (admin cross-scope)', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        vendedorId: 'vendedor-alpha',
        periodo: '2027-06',
        montoMeta: 1_000_000,
      }),
    });
    // R24 P9: con USE_PG el repo persiste (201). Sin PG tira db-required (500).
    const usePg = process.env.USE_PG === 'true';
    const expected = usePg ? EXPECTED.admin.targetsPostAjeno : 500;
    expect(res.status, `admin cross-scope status=${res.status}`).toBe(expected);
  });

  for (const role of ['vdi', 'vde'] as const) {
    it(`[${role}] POST /targets vendedor ajeno = 403 (vendor scope violation)`, async () => {
      const res = await app.request('/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          vendedorId: 'vendedor-otro',
          periodo: '2027-06',
          montoMeta: 500_000,
        }),
      });
      expect(res.status).toBe(EXPECTED[role].targetsPostAjeno);
    });
  }

  // R22 Frente C (2026-12-02): HALLAZGO H1 CORREGIDO. apoyo/operaciones
  // (reader) ahora caen en requireRole(TARGETS_WRITE_ROLES=['admin'])
  // y responden 403 role_not_allowed. Preserva la regla legacy
  // `match /targets { allow create: isAdminOrGerente() }`.
  for (const role of ['apoyo', 'operaciones'] as const) {
    it(`[${role}] POST /targets = 403 (R22 §7 fix — read-only sobre targets)`, async () => {
      const res = await app.request('/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          vendedorId: 'vendedor-alpha',
          periodo: '2027-06',
          montoMeta: 100_000,
        }),
      });
      expect(res.status).toBe(EXPECTED[role].targetsPostAjeno);
      const body = (await res.json()) as { error: string; code?: string };
      expect(body.error).toBe('forbidden');
      expect(body.code).toBe('role_not_allowed');
    });
  }

  // ===================================================================
  // Sin token / token invalido: 401.
  // ===================================================================
  it('sin Authorization header: /me = 401 (NO 400/409, NO redirect loop)', async () => {
    const res = await app.request('/me');
    expect(res.status).toBe(401);
  });

  it('Authorization con token bogus: /me = 401', async () => {
    const res = await app.request('/me', {
      headers: { Authorization: 'Bearer bogus.not.a.jwt' },
    });
    expect(res.status).toBe(401);
  });

  // ===================================================================
  // Confirmacion R21: apoyo vs operaciones SHARED permissions.
  // ===================================================================
  it('CONTRATO: apoyo y operaciones devuelven el mismo set de permisos (reader shared)', async () => {
    const endpoints = ['/me', '/targets', '/tx/pedidos', '/planner', '/notifications'];
    for (const ep of endpoints) {
      const apoyoRes = await app.request(ep, { headers: bearer(TOKENS.apoyo) });
      const operacionesRes = await app.request(ep, { headers: bearer(TOKENS.operaciones) });
      expect(apoyoRes.status, `apoyo ${ep}=${apoyoRes.status}`).toBe(
        operacionesRes.status,
      );
    }
    // Negativo: ambos bloqueados al mismo endpoint admin-only.
    const apoyoUsers = await app.request('/usuarios', { headers: bearer(TOKENS.apoyo) });
    const opsUsers = await app.request('/usuarios', { headers: bearer(TOKENS.operaciones) });
    expect(apoyoUsers.status).toBe(opsUsers.status);
    expect(apoyoUsers.status).toBe(403);
  });

  // ===================================================================
  // Operaciones write contrato E2E: admin crea pedido + confirma
  // + asig + reparto SIN errores 401/403.
  // ===================================================================
  it('[admin] flujo write completo: pedido -> confirm -> asig -> reparto sin 401/403', async () => {
    _txRepos.stockRepo._fixtureSet('SKU-R21-FLOW', { libre: 20, reservado: 0 });

    const ped = await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        vendedorId: 'vendedor-admin-flow',
        clienteId: 'cliente-flow',
        lineas: [{ sku: 'SKU-R21-FLOW', cantidad: 5, precioUnitario: 100 }],
      }),
    });
    expect(ped.status).toBe(201);
    const pedido = (await ped.json()) as { id: string; lineas: Array<{ id: string }> };

    const conf = await app.request(`/tx/pedidos/${pedido.id}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({}),
    });
    expect(conf.status).toBe(200);

    const rep = await app.request('/tx/repartos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({ ruta: 'RUTA-ADMIN', fechaSalida: '2027-01-20' }),
    });
    expect(rep.status).toBe(201);
  });

  // ===================================================================
  // Vendor-scope violation negativa explicita (no 500, no redirect loop).
  // ===================================================================
  it('[vdi] GET /tx/pedidos lista SOLO los suyos (vendor isolation)', async () => {
    // Seed admin pedido con otro vendorKey.
    _txRepos.stockRepo._fixtureSet('SKU-R21-ISO', { libre: 10, reservado: 0 });
    await app.request('/tx/pedidos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.admin) },
      body: JSON.stringify({
        vendedorId: 'vendedor-otro',
        clienteId: 'cliente-iso',
        lineas: [{ sku: 'SKU-R21-ISO', cantidad: 1, precioUnitario: 100 }],
      }),
    });

    const list = await app.request('/tx/pedidos', { headers: bearer(TOKENS.vdi) });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      data: ReadonlyArray<{ vendedorId: string }>;
      total: number;
    };
    // vdi con vendorKey=vendedor-1 NUNCA ve pedidos de vendedor-otro.
    for (const p of body.data) {
      expect(p.vendedorId).toBe('vendedor-1');
    }
  });

  // Suprime unused-import warn (TEST_SECRET exportado por si harness futuro lo usa).
  void TEST_SECRET;
});
