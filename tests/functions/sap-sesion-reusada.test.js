// Mejora de velocidad 4: una sesión de SAP guardada por proceso.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetSesionesReusadas,
  SESION_TTL_MS,
  sesionReusada,
} from '../../functions/core/sap-sesion-reusada.js';

function sapFalso() {
  let n = 0;
  const fetch = vi.fn(async (url) => {
    if (String(url).endsWith('/Login')) {
      n++;
      return new Response('{}', {
        status: 200,
        headers: { 'set-cookie': `B1SESSION=s${n}; path=/, ROUTEID=.node1; path=/` },
      });
    }
    return new Response(null, { status: 204 });
  });
  const cuenta = (fin) => fetch.mock.calls.filter(([u]) => String(u).endsWith(fin)).length;
  return {
    deps: {
      fetch,
      sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
    },
    logins: () => cuenta('/Login'),
    logouts: () => cuenta('/Logout'),
  };
}

beforeEach(() => _resetSesionesReusadas());

describe('sesionReusada', () => {
  it('guarda la cookie completa, con ROUTEID', async () => {
    const s = sapFalso();
    const ses = await sesionReusada('p').tomar(s.deps);
    expect(ses.cookie).toBe('B1SESSION=s1; ROUTEID=.node1');
    expect(ses.nueva).toBe(true);
  });

  it('dos usos seguidos: un solo login y ningún logout', async () => {
    const s = sapFalso();
    const r = sesionReusada('p');
    const a = await r.tomar(s.deps);
    await r.devolver(a, true, s.deps);
    const b = await r.tomar(s.deps);
    await r.devolver(b, true, s.deps);
    expect(b.cookie).toBe(a.cookie);
    expect(b.nueva).toBe(false);
    expect(s.logins()).toBe(1);
    expect(s.logouts()).toBe(0);
  });

  it('devuelta con error: se descarta, se cierra y la próxima hace login', async () => {
    const s = sapFalso();
    const r = sesionReusada('p');
    await r.devolver(await r.tomar(s.deps), false, s.deps);
    expect(s.logouts()).toBe(1);
    const b = await r.tomar(s.deps);
    expect(b.cookie).toBe('B1SESSION=s2; ROUTEID=.node1');
    expect(s.logins()).toBe(2);
  });

  it('vencida a los 25 minutos: cierra la vieja y abre otra', async () => {
    const s = sapFalso();
    let t = 0;
    const r = sesionReusada('p', { now: () => t });
    await r.devolver(await r.tomar(s.deps), true, s.deps);
    t = SESION_TTL_MS;
    const b = await r.tomar(s.deps);
    expect(b.nueva).toBe(true);
    expect(s.logins()).toBe(2);
    expect(s.logouts()).toBe(1);
  });

  it('si la guardada está en uso, abre una aparte y la cierra al devolverla', async () => {
    const s = sapFalso();
    const r = sesionReusada('p');
    const a = await r.tomar(s.deps);
    const b = await r.tomar(s.deps);
    expect(b.cookie).not.toBe(a.cookie);
    await r.devolver(b, true, s.deps);
    expect(s.logouts()).toBe(1);
    await r.devolver(a, true, s.deps);
    const c = await r.tomar(s.deps);
    expect(c.cookie).toBe(a.cookie);
  });

  it('cada proceso tiene su propia sesión', async () => {
    const s = sapFalso();
    const a = await sesionReusada('planner').tomar(s.deps);
    const b = await sesionReusada('proxy').tomar(s.deps);
    expect(a.cookie).not.toBe(b.cookie);
  });

  it('si el login falla, propaga el error y no guarda nada', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 401 }));
    const deps = {
      fetch,
      sapConfig: { url: 'https://sap.test', companyDB: 'd', userName: 'u', password: 'p' },
    };
    await expect(sesionReusada('p').tomar(deps)).rejects.toThrow('401');
  });
});

describe('conexión en functions/index.js', () => {
  const index = readFileSync(new URL('../../functions/index.js', import.meta.url), 'utf8');
  const cuerpo = (nombre) => {
    const desde = index.indexOf(`export const ${nombre} = `);
    const hasta = index.indexOf('\nexport const ', desde + 10);
    return index.slice(desde, hasta).replace(/\s+/g, ' ');
  };
  it.each([
    ['plannerFastSyncToApp', "sesionReusada('planner')"],
    ['sapProxy', "sesionReusada('sapProxyLectura')"],
  ])('%s usa su sesión reusada y respeta el interruptor', (nombre, uso) => {
    const c = cuerpo(nombre);
    expect(c).toContain(uso);
    expect(c).toContain('sap_session_pool_disabled === true ? undefined');
  });
  it('sapProxy sigue aplicando el límite antes de leer la configuración', () => {
    const c = cuerpo('sapProxy');
    expect(c.indexOf('checkAndIncrementRateLimit')).toBeLessThan(
      c.indexOf("db.doc('app_config/sap_integration')")
    );
  });
});
