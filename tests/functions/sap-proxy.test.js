import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractSessionCookies,
  handleSapProxy,
  makeHttpsError,
} from '../../functions/core/sap-proxy-core.js';

/** Helper para construir deps con overrides. */
function makeDeps(over = {}) {
  return {
    getUserRole: vi.fn(async () => 'admin'),
    fetch: vi.fn(async (url) => makeSlResponse(url)),
    sapConfig: {
      // v935 (Sprint 2 MED-02): host debe estar en ALLOWED_SAP_HOSTS.
      url: 'https://shimano-sap.seidor.com.ar:50000',
      companyDB: 'SHIMANO_TST_06',
      userName: 'APP_VENDEDORES',
      password: 'super-secret',
    },
    log: vi.fn(),
    ...over,
  };
}

/** Simula respuestas del Service Layer según el path llamado. */
function makeSlResponse(url) {
  if (url.endsWith('/b1s/v1/Login')) {
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'B1SESSION=abc123; path=/, ROUTEID=.node1; path=/' },
      text: async () => JSON.stringify({ SessionId: 'abc123' }),
    };
  }
  if (url.endsWith('/b1s/v1/Logout')) {
    return { ok: true, status: 204, headers: { get: () => null }, text: async () => '' };
  }
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify({ value: [{ ItemCode: 'SKU1' }] }),
  };
}

describe('extractSessionCookies', () => {
  it('extrae B1SESSION y ROUTEID', () => {
    const raw = 'B1SESSION=abc; path=/; HttpOnly, ROUTEID=.node1; path=/';
    expect(extractSessionCookies(raw)).toBe('B1SESSION=abc; ROUTEID=.node1');
  });
  it('vacío si no viene set-cookie', () => {
    expect(extractSessionCookies(null)).toBe('');
    expect(extractSessionCookies('')).toBe('');
  });
  it('ignora cookies desconocidas', () => {
    expect(extractSessionCookies('OTHER=x, B1SESSION=abc')).toBe('B1SESSION=abc');
  });
});

describe('handleSapProxy — auth', () => {
  it('sin auth → unauthenticated', async () => {
    const deps = makeDeps();
    await expect(handleSapProxy({ endpoint: '/b1s/v1/Items' }, null, deps)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('auth pero sin rol → permission-denied', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => null) });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('vendedor GET /Items → OK (lectura permitida)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=10' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ value: [{ ItemCode: 'SKU1' }] });
  });

  it('vendedor POST /Quotations → permission-denied', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/Quotations', method: 'POST', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('interno POST /Quotations → permission-denied (solo admin/gerente)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'interno') });
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/Quotations', method: 'POST', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('gerente POST /Quotations → OK', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'gerente') });
    const res = await handleSapProxy(
      { endpoint: '/b1s/v1/Quotations', method: 'POST', body: { CardCode: 'C1' } },
      { uid: 'u1' },
      deps
    );
    expect(res.status).toBe(200);
  });

  it('viewer GET /Items → permission-denied', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'viewer') });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('handleSapProxy — sanitización', () => {
  it('endpoint sin /b1s/v1/ prefix → invalid-argument (protege SSRF)', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy({ endpoint: 'https://evil.com/steal' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('endpoint vacío → invalid-argument', async () => {
    const deps = makeDeps();
    await expect(handleSapProxy({ endpoint: '' }, { uid: 'u1' }, deps)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });

  it('method no soportado → invalid-argument', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/Items', method: /** @type {any} */ ('HEAD') },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('data sin endpoint → invalid-argument', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(/** @type {any} */ ({}), { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  // v917 (SecAudit Sprint 0 CRIT-02): path traversal + whitelist por (method, resource)
  it('CRIT-02: path traversal /Items/../Invoices → invalid-argument', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/Items/../Invoices', method: 'POST', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('CRIT-02: doble slash /b1s/v1//Items → invalid-argument', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1//Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('CRIT-02: resource lowercase → invalid-argument (PascalCase enforced)', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('CRIT-02: admin POST /Invoices → permission-denied (no whitelist)', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/Invoices', method: 'POST', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('CRIT-02: admin POST /JournalEntries → permission-denied', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/JournalEntries', method: 'POST', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('CRIT-02: admin DELETE /Items → permission-denied (DELETE_ALLOWED vacío)', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy({ endpoint: "/b1s/v1/Items('X')", method: 'DELETE' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('CRIT-02: admin PATCH /BusinessPartners → permission-denied (PATCH solo Quotations)', async () => {
    const deps = makeDeps();
    await expect(
      handleSapProxy(
        { endpoint: "/b1s/v1/BusinessPartners('C1')", method: 'PATCH', body: {} },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('CRIT-02: gerente POST /Quotations(1)/Cancel → OK (subresource Cancel)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'gerente') });
    const res = await handleSapProxy(
      { endpoint: '/b1s/v1/Quotations(1)/Cancel', method: 'POST' },
      { uid: 'u1' },
      deps
    );
    expect(res.status).toBe(200);
  });

  it('CRIT-02: vendedor GET /SQLQueries(name)/List → OK (stock query)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const res = await handleSapProxy(
      { endpoint: "/b1s/v1/SQLQueries('ItemStockByWhs')/List?ItemCode='X'" },
      { uid: 'u1' },
      deps
    );
    expect(res.status).toBe(200);
  });

  it('CRIT-02: vendedor GET /ItemWarehouseInfoCollection(...) → OK', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const res = await handleSapProxy(
      { endpoint: "/b1s/v1/ItemWarehouseInfoCollection('X','W07')" },
      { uid: 'u1' },
      deps
    );
    expect(res.status).toBe(200);
  });
});

describe('handleSapProxy — SL relay', () => {
  let deps;
  beforeEach(() => {
    deps = makeDeps();
  });

  it('llama Login con creds correctas', async () => {
    await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    const loginCall = deps.fetch.mock.calls.find((c) => c[0].endsWith('/Login'));
    expect(loginCall).toBeTruthy();
    const body = JSON.parse(loginCall[1].body);
    expect(body).toEqual({
      CompanyDB: 'SHIMANO_TST_06',
      UserName: 'APP_VENDEDORES',
      Password: 'super-secret',
    });
  });

  it('forward call usa Cookie de la sesión', async () => {
    await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    const proxyCall = deps.fetch.mock.calls.find((c) => c[0].includes('/Items'));
    expect(proxyCall[1].headers.Cookie).toBe('B1SESSION=abc123; ROUTEID=.node1');
  });

  it('POST forward incluye body serializado', async () => {
    await handleSapProxy(
      { endpoint: '/b1s/v1/Quotations', method: 'POST', body: { CardCode: 'C1', DocLines: [] } },
      { uid: 'u1' },
      deps
    );
    const proxyCall = deps.fetch.mock.calls.find((c) => c[0].endsWith('/Quotations'));
    expect(JSON.parse(proxyCall[1].body)).toEqual({ CardCode: 'C1', DocLines: [] });
  });

  it('llama Logout después del forward (hygiene)', async () => {
    await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    const logoutCall = deps.fetch.mock.calls.find((c) => c[0].endsWith('/Logout'));
    expect(logoutCall).toBeTruthy();
  });

  it('Login fail → unavailable con status del SL', async () => {
    deps.fetch = vi.fn(async (url) => {
      if (url.endsWith('/Login')) {
        return {
          ok: false,
          status: 401,
          headers: { get: () => null },
          text: async () => 'auth failed',
        };
      }
      return makeSlResponse(url);
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('Login no devuelve cookies → unavailable', async () => {
    deps.fetch = vi.fn(async (url) => {
      if (url.endsWith('/Login')) {
        return { ok: true, status: 200, headers: { get: () => '' }, text: async () => '{}' };
      }
      return makeSlResponse(url);
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('sapConfig incompleto → internal', async () => {
    deps.sapConfig = { url: '', companyDB: '', userName: '', password: '' };
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'internal' });
  });

  it('response no-JSON queda como string (no rompe)', async () => {
    deps.fetch = vi.fn(async (url) => {
      if (url.endsWith('/Login')) return makeSlResponse(url);
      if (url.endsWith('/Logout')) return makeSlResponse(url);
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => 'not-json' };
    });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(res.body).toBe('not-json');
  });

  it('logout fail se traga (no rompe la response)', async () => {
    const okCalls = [];
    deps.fetch = vi.fn(async (url, _init) => {
      if (url.endsWith('/Logout')) throw new Error('network err');
      okCalls.push(url);
      return makeSlResponse(url);
    });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
});

describe('handleSapProxy — no leaks', () => {
  it('la response NO incluye la password', async () => {
    const deps = makeDeps();
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(JSON.stringify(res)).not.toContain('super-secret');
  });

  it('log NO incluye la password (paranoia)', async () => {
    const logs = [];
    const deps = makeDeps({ log: (msg, extra) => logs.push({ msg, extra }) });
    await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    for (const entry of logs) {
      expect(JSON.stringify(entry)).not.toContain('super-secret');
    }
  });
});

describe('handleSapProxy — v935 MED-02 host allowlist', () => {
  it('CRIT: rechaza host no listado (attacker.com) — evita cred exfil', async () => {
    const deps = makeDeps({
      sapConfig: {
        url: 'https://attacker.com/sap',
        companyDB: 'SHIMANO_TST_06',
        userName: 'APP_VENDEDORES',
        password: 'super-secret',
      },
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });
  it('CRIT: rechaza host tipo-squat "shimano-sap.evilcorp.ar" (subdomain trickery)', async () => {
    const deps = makeDeps({
      sapConfig: {
        url: 'https://shimano-sap.evilcorp.ar/sap',
        companyDB: 'SHIMANO_TST_06',
        userName: 'APP_VENDEDORES',
        password: 'super-secret',
      },
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });
  it('rechaza URL malformada', async () => {
    const deps = makeDeps({
      sapConfig: {
        url: 'not-a-url',
        companyDB: 'X',
        userName: 'X',
        password: 'X',
      },
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'internal' });
  });
  it('acepta host listado (shimano-sap.seidor.com.ar)', async () => {
    const deps = makeDeps();
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
  it('acepta host listado con puerto (:50000)', async () => {
    const deps = makeDeps({
      sapConfig: {
        url: 'https://shimano-sap.seidor.com.ar:50000',
        companyDB: 'X',
        userName: 'X',
        password: 'X',
      },
    });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
});

describe('handleSapProxy — v935 MED-06 per-role read scoping', () => {
  it('CRIT: vendedor NO puede GET /BusinessPartners (evita pull credit DB)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    await expect(
      handleSapProxy(
        { endpoint: '/b1s/v1/BusinessPartners?$select=CardCode,CreditLine' },
        { uid: 'u1' },
        deps
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('CRIT: interno NO puede GET /BusinessPartners', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'interno') });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/BusinessPartners' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('CRIT: vendedor NO puede GET /SalesPersons (info comercial)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/SalesPersons' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('CRIT: vendedor NO puede GET /Inventory', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Inventory' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('vendedor sigue pudiendo GET /Items (flow legitimo)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/Items' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
  it('vendedor sigue pudiendo GET /ItemWarehouseInfoCollection + /SQLQueries', async () => {
    const deps1 = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const r1 = await handleSapProxy(
      { endpoint: "/b1s/v1/ItemWarehouseInfoCollection('X','W07')" },
      { uid: 'u1' },
      deps1
    );
    expect(r1.status).toBe(200);
    const deps2 = makeDeps({ getUserRole: vi.fn(async () => 'vendedor') });
    const r2 = await handleSapProxy(
      { endpoint: "/b1s/v1/SQLQueries('X')/List" },
      { uid: 'u1' },
      deps2
    );
    expect(r2.status).toBe(200);
  });
  it('interno puede GET /Quotations y /Orders (troubleshoot ASIG/BO)', async () => {
    const deps1 = makeDeps({ getUserRole: vi.fn(async () => 'interno') });
    const r1 = await handleSapProxy({ endpoint: '/b1s/v1/Quotations' }, { uid: 'u1' }, deps1);
    expect(r1.status).toBe(200);
    const deps2 = makeDeps({ getUserRole: vi.fn(async () => 'interno') });
    const r2 = await handleSapProxy({ endpoint: '/b1s/v1/Orders' }, { uid: 'u1' }, deps2);
    expect(r2.status).toBe(200);
  });
  it('admin sigue pudiendo GET /BusinessPartners (uso legitimo panel)', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'admin') });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/BusinessPartners' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
  it('gerente sigue pudiendo GET /BusinessPartners', async () => {
    const deps = makeDeps({ getUserRole: vi.fn(async () => 'gerente') });
    const res = await handleSapProxy({ endpoint: '/b1s/v1/BusinessPartners' }, { uid: 'u1' }, deps);
    expect(res.status).toBe(200);
  });
});

describe('handleSapProxy — sesión reusada para lecturas (mejora de velocidad 4)', () => {
  /** Sesión falsa que cuenta usos. */
  function sesionFalsa({ nueva = false } = {}) {
    const devueltas = [];
    let n = 0;
    return {
      devueltas,
      tomadas: () => n,
      tomar: vi.fn(async () => {
        n++;
        return { cookie: `B1SESSION=r${n}`, nueva: n > 1 ? true : nueva };
      }),
      devolver: vi.fn(async (s, ok) => {
        devueltas.push({ cookie: s.cookie, ok });
      }),
    };
  }
  const llamadasA = (deps, fin) =>
    deps.fetch.mock.calls.filter(([u]) => String(u).endsWith(fin)).length;

  it('una lectura usa la sesión reusada: sin Login ni Logout', async () => {
    const sesionLectura = sesionFalsa();
    const deps = makeDeps({ sesionLectura });
    const r = await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps);
    expect(r.status).toBe(200);
    expect(llamadasA(deps, '/Login')).toBe(0);
    expect(llamadasA(deps, '/Logout')).toBe(0);
    expect(deps.fetch.mock.calls[0][1].headers.Cookie).toBe('B1SESSION=r1');
    expect(sesionLectura.devueltas).toEqual([{ cookie: 'B1SESSION=r1', ok: true }]);
  });

  it('si SAP dio la sesión por vencida (401), la descarta y reintenta una vez con otra', async () => {
    const sesionLectura = sesionFalsa();
    let primera = true;
    const deps = makeDeps({
      sesionLectura,
      fetch: vi.fn(async (url) => {
        if (primera) {
          primera = false;
          return { ok: false, status: 401, headers: { get: () => null }, text: async () => '{}' };
        }
        return makeSlResponse(url);
      }),
    });
    const r = await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps);
    expect(r.status).toBe(200);
    expect(sesionLectura.devueltas).toEqual([
      { cookie: 'B1SESSION=r1', ok: false },
      { cookie: 'B1SESSION=r2', ok: true },
    ]);
  });

  it('con sesión recién abierta, un 401 no se reintenta', async () => {
    const sesionLectura = sesionFalsa({ nueva: true });
    const deps = makeDeps({
      sesionLectura,
      fetch: vi.fn(async () => ({
        ok: false,
        status: 401,
        headers: { get: () => null },
        text: async () => '{}',
      })),
    });
    const r = await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps);
    expect(r.status).toBe(401);
    expect(sesionLectura.tomadas()).toBe(1);
    expect(sesionLectura.devueltas).toEqual([{ cookie: 'B1SESSION=r1', ok: false }]);
  });

  it('los envíos (POST de ofertas) siguen con login y logout propios', async () => {
    const sesionLectura = sesionFalsa();
    const deps = makeDeps({ sesionLectura });
    await handleSapProxy(
      { endpoint: '/b1s/v1/Quotations', method: 'POST', body: { CardCode: 'C1' } },
      { uid: 'u1' },
      deps
    );
    expect(sesionLectura.tomar).not.toHaveBeenCalled();
    expect(llamadasA(deps, '/Login')).toBe(1);
    expect(llamadasA(deps, '/Logout')).toBe(1);
  });

  it('si no puede abrir sesión, responde unavailable', async () => {
    const sesionLectura = {
      tomar: vi.fn(async () => {
        throw new Error('SL login failed status=500');
      }),
      devolver: vi.fn(),
    };
    const deps = makeDeps({ sesionLectura });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps)
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('el registro sapProxy OK lleva durMs y si hubo login', async () => {
    const deps = makeDeps({ sesionLectura: sesionFalsa() });
    await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps);
    const ok = deps.log.mock.calls.find(([m]) => m === 'sapProxy OK')[1];
    expect(ok).toMatchObject({ login: false });
    expect(typeof ok.durMs).toBe('number');
  });

  it('sin sesión reusada (interruptor apagado), la lectura hace login y logout como antes', async () => {
    const deps = makeDeps();
    await handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps);
    expect(llamadasA(deps, '/Login')).toBe(1);
    expect(llamadasA(deps, '/Logout')).toBe(1);
    expect(deps.log.mock.calls.find(([m]) => m === 'sapProxy OK')[1]).toMatchObject({
      login: true,
    });
  });
});

describe('handleSapProxy — error de red con sesión reusada', () => {
  it('si la llamada tira error, la sesión se devuelve para descartar', async () => {
    const devueltas = [];
    const sesionLectura = {
      tomar: vi.fn(async () => ({ cookie: 'B1SESSION=r1', nueva: false })),
      devolver: vi.fn(async (_s, ok) => devueltas.push(ok)),
    };
    const deps = makeDeps({
      sesionLectura,
      fetch: vi.fn(async () => {
        throw new Error('fetch failed');
      }),
    });
    await expect(
      handleSapProxy({ endpoint: '/b1s/v1/Items?$top=1' }, { uid: 'u1' }, deps)
    ).rejects.toThrow('fetch failed');
    expect(devueltas).toEqual([false]);
  });
});
