/**
 * P0 — listeners de clientes sobreviven el login.
 *
 * Incidente: en main 9b4c1f2 applyRolePermissions() registraba los listeners
 * de clientes y, al terminar password/TOTP, attachFirebaseListeners() los
 * desmontaba. El primer snapshot podía llegar después, pero ya no tenía
 * callback; volver a la pestaña era el único reintento efectivo.
 *
 * Estas pruebas combinan el contrato estático del inline real con un fake de
 * Firestore de primer snapshot demorado. El fake hace explícito el ciclo que
 * el browser ejecuta, sin requerir credenciales ni datos de producción.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('index.html', 'utf8');
const authStart = html.indexOf('fbAuth.onAuthStateChanged(async user => {');
const authEnd = html.indexOf('// TOTP - Two-Factor Authentication', authStart);
const authBlock = html.slice(authStart, authEnd);
const attachStart = html.indexOf('function attachFirebaseListeners(){');
const attachEnd = html.indexOf('// ========== Override de saves', attachStart);
const attachBlock = html.slice(attachStart, attachEnd);

describe('P0 — contrato del ciclo de auth en index.html', () => {
  it('desmonta y limpia estado de clientes antes de cambiar currentUser', () => {
    expect(authStart).toBeGreaterThan(-1);
    expect(authEnd).toBeGreaterThan(authStart);

    const detachAt = authBlock.indexOf('detachFirebaseListeners();');
    const currentUserAt = authBlock.indexOf('currentUser = user;');
    expect(detachAt).toBeGreaterThan(-1);
    expect(currentUserAt).toBeGreaterThan(detachAt);

    for (const cleanup of [
      'approvedAltasList = [];',
      'approvedAltasByLoc = {};',
      '_approvedAltasListenerVendor = null;',
      'window.clientMasterCache.clear()',
    ]) {
      const at = authBlock.indexOf(cleanup);
      expect(at, `${cleanup} debe limpiar el estado de la sesión previa`).toBeGreaterThan(detachAt);
      expect(at, `${cleanup} debe ocurrir antes del nuevo currentUser`).toBeLessThan(currentUserAt);
    }
  });

  it('no vuelve a desmontar listeners al terminar password/TOTP ni en logout', () => {
    // Solo el inicio de la transición auth hace teardown. En particular,
    // attachFirebaseListeners() puede sumar sus listeners propios, pero no
    // cancelar los ya iniciados por applyRolePermissions().
    expect(attachStart).toBeGreaterThan(-1);
    expect(attachEnd).toBeGreaterThan(attachStart);
    expect(authBlock.match(/detachFirebaseListeners\(\);/g) || []).toHaveLength(1);
    expect(attachBlock).not.toContain('detachFirebaseListeners();');

    const logoutAt = authBlock.lastIndexOf('} else {');
    expect(logoutAt).toBeGreaterThan(-1);
    const logoutBlock = authBlock.slice(logoutAt);
    expect(logoutBlock).not.toContain('detachFirebaseListeners();');
    expect(logoutBlock).toContain('userRole = null; assignedVendor = null;');
  });

  it('mantiene los cuatro contadores como carga, no como cero, antes del primer resultado', () => {
    // Header + sidebar: los ocho números arrancan como “—” dentro de
    // .is-loading. El helper stat-card-state ya muestra error/reintento cuando
    // corresponde; este fix no toma cache como autorización ni lo altera.
    expect(html.match(/class="stat-box is-loading"/g) || []).toHaveLength(8);
    expect(html.match(/title="Cargando datos…">—<\/div>/g) || []).toHaveLength(8);
    expect(html).toContain('renderStatCard(el, { loaded: true, value: _statLocVal })');
  });
});

const CLIENTS = [
  { id: 'cliente-vde-a', assignedVendor: 'VDE_A' },
  { id: 'cliente-vde-b', assignedVendor: 'VDE_B' },
  { id: 'cliente-admin', assignedVendor: 'CENTRAL' },
];

function clientsForScope(scope) {
  if (scope.role === 'admin' || scope.role === 'viewer') return CLIENTS;
  const vendors =
    scope.role === 'interno' ? new Set(scope.partnerVendors) : new Set([scope.assignedVendor]);
  return CLIENTS.filter((client) => vendors.has(client.assignedVendor));
}

/** Fake de onSnapshot: el test decide cuándo llega el primer resultado. */
function createDelayedSnapshots() {
  const subscriptions = [];
  return {
    subscribe(scope, callback) {
      const subscription = { scope, callback, active: true };
      subscriptions.push(subscription);
      return subscription;
    },
    unsubscribe(subscription) {
      subscription.active = false;
    },
    deliver(subscription) {
      if (!subscription.active) return false;
      subscription.callback(clientsForScope(subscription.scope));
      return true;
    },
  };
}

/**
 * Modelo mínimo del orden real de index.html:
 *   auth transition -> applyRolePermissions (subscribe clientes)
 *   -> password/TOTP -> attachFirebaseListeners.
 *
 * `detachOnAttach` representa el defecto de main y permite demostrar que un
 * snapshot lento no es la causa: la suscripción ya fue cancelada antes de que
 * Firestore pudiera entregar el resultado.
 */
function createLoginHarness({ detachOnAttach }) {
  const firestore = createDelayedSnapshots();
  const state = {
    currentUser: null,
    clientMasterCache: new Map([['sesion-anterior', { id: 'sesion-anterior' }]]),
    approvedAltasList: [{ id: 'sesion-anterior' }],
    approvedAltasByLoc: { OLD: [{ id: 'sesion-anterior' }] },
    approvedAltasListenerVendor: 'OLD',
    clientSubscription: null,
    lastClientSubscription: null,
    visibilitychangeCalls: 0,
  };

  const detach = () => {
    if (state.clientSubscription) firestore.unsubscribe(state.clientSubscription);
    state.clientSubscription = null;
  };

  const resetClientState = () => {
    state.approvedAltasList = [];
    state.approvedAltasByLoc = {};
    state.approvedAltasListenerVendor = null;
    state.clientMasterCache.clear();
  };

  const applyRolePermissions = (scope) => {
    state.clientSubscription = firestore.subscribe(scope, (clients) => {
      state.clientMasterCache.clear();
      for (const client of clients) state.clientMasterCache.set(client.id, client);
    });
    state.lastClientSubscription = state.clientSubscription;
  };

  const attachFirebaseListeners = () => {
    if (detachOnAttach) detach();
  };

  return {
    state,
    async authStateChanged(user, scope) {
      // Fixed production order: must run before currentUser assignment.
      detach();
      resetClientState();
      state.currentUser = user;
      if (!user) return;
      applyRolePermissions(scope);
      // password gate + TOTP gate complete here; no snapshot yet.
      attachFirebaseListeners();
    },
    deliverFirstSnapshot(subscription = state.clientSubscription || state.lastClientSubscription) {
      return firestore.deliver(subscription);
    },
  };
}

describe('P0 — primer snapshot de clientes demorado', () => {
  const cases = [
    {
      name: 'vendedor externo',
      scope: { role: 'vendedor', assignedVendor: 'VDE_A' },
      allowed: ['cliente-vde-a'],
      denied: ['cliente-vde-b', 'cliente-admin'],
    },
    {
      name: 'interno con parejas',
      scope: { role: 'interno', partnerVendors: ['VDE_A', 'VDE_B'] },
      allowed: ['cliente-vde-a', 'cliente-vde-b'],
      denied: ['cliente-admin'],
    },
    {
      name: 'admin',
      scope: { role: 'admin' },
      allowed: CLIENTS.map((client) => client.id),
      denied: [],
    },
    {
      name: 'viewer',
      scope: { role: 'viewer' },
      allowed: CLIENTS.map((client) => client.id),
      denied: [],
    },
  ];

  it('reproduce que main cancela el listener antes del primer snapshot', async () => {
    const main = createLoginHarness({ detachOnAttach: true });
    await main.authStateChanged({ uid: 'vendedor-a' }, cases[0].scope);

    // El snapshot no es lento: aunque llegue después de los gates, main ya
    // canceló la suscripción. No hubo visibilitychange que la reabra.
    expect(main.deliverFirstSnapshot()).toBe(false);
    expect(main.state.clientMasterCache.size).toBe(0);
    expect(main.state.visibilitychangeCalls).toBe(0);
  });

  it.each(cases)(
    '$name recibe el snapshot demorado sin visibilitychange y solo puede elegir clientes autorizados',
    async ({ scope, allowed, denied }) => {
      const fixed = createLoginHarness({ detachOnAttach: false });
      await fixed.authStateChanged({ uid: 'test-user' }, scope);

      expect(fixed.state.clientMasterCache.size).toBe(0);
      expect(fixed.deliverFirstSnapshot()).toBe(true);
      expect(fixed.state.visibilitychangeCalls).toBe(0);
      for (const id of allowed) expect(fixed.state.clientMasterCache.has(id)).toBe(true);
      for (const id of denied) expect(fixed.state.clientMasterCache.has(id)).toBe(false);
    }
  );

  it('logout cancela, limpia el estado, y no acepta un snapshot posterior', async () => {
    const fixed = createLoginHarness({ detachOnAttach: false });
    await fixed.authStateChanged({ uid: 'vendedor-a' }, cases[0].scope);
    const oldSubscription = fixed.state.clientSubscription;

    await fixed.authStateChanged(null, null);

    expect(oldSubscription.active).toBe(false);
    expect(fixed.state.currentUser).toBeNull();
    expect(fixed.state.clientMasterCache.size).toBe(0);
    expect(fixed.state.approvedAltasList).toEqual([]);
    expect(fixed.state.approvedAltasByLoc).toEqual({});
    expect(fixed.state.approvedAltasListenerVendor).toBeNull();
    expect(fixed.deliverFirstSnapshot(oldSubscription)).toBe(false);
  });

  it('cambio de cuenta descarta el snapshot y la cache de la cuenta anterior', async () => {
    const fixed = createLoginHarness({ detachOnAttach: false });
    await fixed.authStateChanged({ uid: 'vendedor-a' }, cases[0].scope);
    const firstAccountSubscription = fixed.state.clientSubscription;

    await fixed.authStateChanged(
      { uid: 'vendedor-b' },
      {
        role: 'vendedor',
        assignedVendor: 'VDE_B',
      }
    );

    expect(firstAccountSubscription.active).toBe(false);
    expect(fixed.state.clientMasterCache.size).toBe(0);
    expect(fixed.deliverFirstSnapshot(firstAccountSubscription)).toBe(false);
    expect(fixed.deliverFirstSnapshot()).toBe(true);
    expect([...fixed.state.clientMasterCache.keys()]).toEqual(['cliente-vde-b']);
  });
});
