import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  decidirArranques,
  diasParaVencer,
  GH_STATUS_DOC,
  RELOJ_DOC,
  relojGithubCore,
  TRABAJOS,
  ultimoTurno,
} from '../../functions/core/reloj-github-core.js';

const utc = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString().slice(0, 16);

function mezclar(a, b) {
  const r = { ...a };
  for (const [k, v] of Object.entries(b)) {
    r[k] = v && typeof v === 'object' && !Array.isArray(v) ? mezclar(a?.[k] || {}, v) : v;
  }
  return r;
}

function fakeDb(docs = {}) {
  const doc = (path) => ({
    path,
    get: async () => ({ data: () => docs[path] }),
    set: async (v, o) => {
      docs[path] = o?.merge ? mezclar(docs[path] || {}, v) : v;
    },
  });
  return {
    docs,
    doc,
    runTransaction: (fn) => fn({ get: (r) => r.get(), set: (r, v, o) => r.set(v, o) }),
  };
}

function fakeGithub({ runs = [], status = 204, vence = null } = {}) {
  const pedidos = [];
  const fetch = vi.fn(async (url, o = {}) => {
    if (o.method === 'POST') {
      pedidos.push({ workflow: /workflows\/([^/]+)\//.exec(url)[1], ...JSON.parse(o.body) });
      return { ok: status < 300, status };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => vence },
      json: async () => ({
        workflow_runs: runs.filter(
          (r) => !url.includes('event=') || r.event === 'workflow_dispatch'
        ),
      }),
    };
  });
  return { fetch, pedidos };
}

const corrida = (workflow, extra = {}) => ({
  id: 1,
  name: workflow,
  path: `.github/workflows/${workflow}`,
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-01-07T12:00:00Z',
  ...extra,
});

describe('trabajos', () => {
  it('ya no manda el correo semanal de cobertura PACHI', () => {
    expect(TRABAJOS.some((t) => t.workflow === 'send-pachi-coverage.yml')).toBe(false);
  });
  it('ya no corre el control diario de backorder (BO Daily Audit)', () => {
    expect(TRABAJOS.some((t) => t.workflow === 'bo-daily-audit.yml')).toBe(false);
  });
});

describe('ultimoTurno', () => {
  // 2026-01-07 es miércoles.
  it.each([
    ['cada hora a y 20', { cada: 60, desfase: 20 }, '2026-01-07T12:19:00Z', '2026-01-07T11:20'],
    ['hora argentina', { horas: ['05:30', '22:30'] }, '2026-01-07T12:00:00Z', '2026-01-07T08:30'],
    ['el de anoche', { horas: ['05:30', '22:30'] }, '2026-01-07T08:00:00Z', '2026-01-07T01:30'],
    [
      'fin de semana',
      { horas: ['16:00'], dias: [1, 2, 3, 4, 5] },
      '2026-01-04T23:00:00Z',
      '2026-01-02T19:00',
    ],
    ['semanal', { horas: ['09:00'], dias: [1] }, '2026-01-12T11:00:00Z', '2026-01-05T12:00'],
  ])('%s', (_n, h, ahora, esperado) => {
    expect(iso(ultimoTurno(h, utc(ahora)))).toBe(esperado);
  });
});

describe('decidirArranques', () => {
  const T = utc('2026-01-07T19:03:00Z'); // miércoles 16:03 ART
  const alDia = () =>
    Object.fromEntries(TRABAJOS.map((t) => [t.clave, ultimoTurno(t.horario, T - 5 * 60000)]));

  it('la primera vez no arranca nada, solo anota', () => {
    const d = decidirArranques({}, T);
    expect(d.arrancar).toEqual([]);
    expect(Object.keys(d.nuevos)).toHaveLength(TRABAJOS.length);
  });

  it('arranca solo lo que le toca', () => {
    const d = decidirArranques(alDia(), T);
    expect(d.arrancar.map((a) => a.trabajo.clave)).toEqual(['ghCorreoStock']);
    expect(decidirArranques({ ...alDia(), ...d.nuevos }, T).arrancar).toEqual([]);
  });

  it('después de un corte largo no manda correos a deshora', () => {
    const tarde = T + 125 * 60000; // 18:08 ART
    const d = decidirArranques(alDia(), tarde);
    const claves = d.arrancar.map((a) => a.trabajo.clave);
    expect(claves).not.toContain('ghCorreoStock');
    expect(claves).toContain('ghBigQueryNovedades');
    // Sin envío automático: el destinatario pidió no recibirlo.
    expect(TRABAJOS.some((t) => t.workflow === 'send-tablero-sar.yml')).toBe(false);
  });
});

describe('relojGithubCore', () => {
  const T = utc('2026-01-07T16:31:00Z'); // 13:31 ART: tocan las novedades de BigQuery
  const turnos = Object.fromEntries(
    TRABAJOS.map((t) => [t.clave, ultimoTurno(t.horario, T - 5 * 60000)])
  );
  const correr = (db, gh, now = T) =>
    relojGithubCore({ db, fetch: gh.fetch, githubToken: 'x', now: () => now });

  it('pide las novedades y no las repite', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const gh = fakeGithub();
    expect((await correr(db, gh)).arrancados).toEqual(['ghBigQueryNovedades']);
    expect(gh.pedidos).toEqual([
      {
        workflow: 'sync-sap-to-bigquery.yml',
        ref: 'main',
        inputs: { modo: 'novedades', history_months: '12' },
      },
    ]);
    await correr(db, gh, T + 60000);
    expect(gh.pedidos).toHaveLength(1);
  });

  it('si GitHub rechaza el pedido avisa y reintenta en la próxima vuelta', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const r = await correr(db, fakeGithub({ status: 401 }));
    expect(r).toMatchObject({ ok: false, arrancados: [] });
    expect(r.error).toContain('401');
    expect((await correr(db, fakeGithub(), T + 120000)).arrancados).toEqual([
      'ghBigQueryNovedades',
    ]);
  });

  it('si se corta sin respuesta no reintenta: pudo haber arrancado', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const gh = fakeGithub();
    gh.fetch.mockRejectedValueOnce(new Error('timeout'));
    expect((await correr(db, gh)).ok).toBe(false);
    expect((await correr(db, gh, T + 120000)).arrancados).toEqual([]);
  });

  it('anota cómo salió cada trabajo y conserva la última buena', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const wf = 'audit-sobreasig-daily.yml';
    await correr(db, fakeGithub({ runs: [corrida(wf)] }));
    const falla = corrida(wf, { id: 2, conclusion: 'failure', created_at: '2026-01-07T13:00:00Z' });
    const enCurso = corrida(wf, { id: 3, status: 'in_progress', conclusion: null });
    await correr(db, fakeGithub({ runs: [enCurso, falla] }), T + 60000);
    expect(db.docs['app_config/sync_status'].syncs.ghControlAsignacion).toMatchObject({
      ok: false,
      ultimaCorrida: '2026-01-07T13:00:00Z',
      ultimaOk: '2026-01-07T12:00:00Z',
    });
    expect(db.docs[GH_STATUS_DOC].workflows[wf]).toMatchObject({
      lastRunStatus: 'in_progress',
      recentFailures: 1,
    });
  });

  it('no confunde la recarga completa con las novedades: comparten workflow', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const wf = 'sync-sap-to-bigquery.yml';
    const titulo = (modo) => ({ display_title: `Sync SAP to BigQuery (${modo})` });
    const runs = [
      corrida(wf, { id: 2, ...titulo('novedades') }),
      corrida(wf, { id: 1, conclusion: 'failure', ...titulo('completa') }),
    ];
    await correr(db, fakeGithub({ runs }));
    const { syncs } = db.docs['app_config/sync_status'];
    expect(syncs.ghBigQueryNovedades.ok).toBe(true);
    expect(syncs.ghBigQuery.ok).toBe(false);
  });

  it('avisa cuando el permiso de GitHub está por vencer', async () => {
    const db = fakeDb({ [RELOJ_DOC]: { turnos } });
    const r = await correr(db, fakeGithub({ vence: '2026-01-20 10:00:00 UTC' }));
    expect(r).toMatchObject({ ok: true, errores: 1 });
    expect(r.detalle).toContain('vence en 12 días');
    expect(diasParaVencer(null, T)).toBeNull();
  });
});

describe('workflows del reloj', () => {
  it.each(TRABAJOS.map((t) => [t.workflow, t]))('%s: sin horario propio', (archivo, t) => {
    const yml = readFileSync(`.github/workflows/${archivo}`, 'utf8');
    // Con los dos relojes correría doble, y algunos mandan correos.
    expect(yml).not.toMatch(/^\s+schedule:/m);
    expect(yml).toMatch(/^\s+workflow_dispatch:/m);
    for (const k of Object.keys(t.inputs || {})) expect(yml).toContain(`      ${k}:`);
    if (t.titulo) {
      const nombre = /^run-name: (.+?)\r?$/m.exec(yml)[1];
      expect(nombre.replace('${{ inputs.modo }}', t.inputs.modo)).toBe(t.titulo);
    }
  });
});
