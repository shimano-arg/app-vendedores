import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLIENTES_STATE_DOC,
  calcularDesde,
  syncClientesAuto,
} from '../../functions/core/sync-clientes-auto-core.js';

// Todos los datos son ficticios.
const AHORA = Date.parse('2026-01-05T12:00:00Z');
const bp = (n, extra) => ({
  CardCode: `C${n}`,
  CardName: `Cliente ${n}`,
  CardType: 'cCustomer',
  U_DIVISION: 'PESCA',
  City: 'Ciudad Ficticia',
  Province: '01',
  Valid: 'tYES',
  ...extra,
});

function armar({ bps = [], fichas = {}, status = 200, estados = 200, cfg = {} } = {}) {
  const docs = { ...cfg };
  const leidas = { consultadas: 0, todas: 0 };
  const escrituras = [];
  const ref = (path) => ({
    path,
    get: async () => ({ exists: !!docs[path], data: () => docs[path] }),
    set: async (d) => void (docs[path] = d),
  });
  const snapFichas = (ids) => ({
    forEach: (cb) =>
      ids.forEach((id) =>
        cb({
          id,
          data: () => ({ ...fichas[id] }),
          ref: {
            set: async (d) => {
              escrituras.push(id);
              Object.assign(fichas[id], d);
            },
          },
        })
      ),
  });
  const fbDb = {
    doc: ref,
    runTransaction: (fn) =>
      fn({
        get: (r) => r.get(),
        set: (r, d) => void (docs[r.path] = d),
        delete: (r) => void delete docs[r.path],
      }),
    collection: () => ({
      where: (_c, _o, codigos) => ({
        get: async () => {
          const ids = Object.keys(fichas).filter((id) => codigos.includes(fichas[id].cardCodeSap));
          leidas.consultadas += ids.length;
          return snapFichas(ids);
        },
      }),
      get: async () => {
        leidas.todas++;
        return snapFichas(Object.keys(fichas));
      },
      add: async (d) => {
        const id = `n${Object.keys(fichas).length}`;
        fichas[id] = d;
        escrituras.push(id);
      },
    }),
  };
  const fetchMock = vi.fn(async (url) => {
    const esEstados = String(url).includes('/States');
    const s = esEstados ? estados : status;
    return {
      ok: s === 200,
      status: s,
      json: async () =>
        esEstados ? { value: [{ Code: '01', Name: 'Provincia X' }] } : { value: bps },
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  const releaseSession = vi.fn();
  const run = () =>
    syncClientesAuto({
      fbDb,
      FieldValue: { serverTimestamp: () => 'TS' },
      sapConfig: { url: 'https://sap.test' },
      now: () => AHORA,
      acquireSession: async () => ({ cookie: 'CRUDA' }),
      releaseSession,
    });
  return { run, docs, fichas, leidas, escrituras, fetchMock, releaseSession };
}

afterEach(() => vi.unstubAllGlobals());

describe('syncClientesAuto', () => {
  it('manda la sesión con el nombre de la cookie y pide solo lo modificado', async () => {
    const a = armar();
    await a.run();
    const [url, opts] = a.fetchMock.mock.calls[0];
    expect(opts.headers.Cookie).toBe('B1SESSION=CRUDA');
    expect(decodeURIComponent(url)).toContain("UpdateDate ge '2025-12-29'");
  });

  it('sin cambios en SAP no lee ninguna ficha', async () => {
    const a = armar();
    expect(await a.run()).toMatchObject({ ok: true, revisados: 0 });
    expect(a.fetchMock).toHaveBeenCalledTimes(1);
    expect(a.leidas).toEqual({ consultadas: 0, todas: 0 });
  });

  it('crea el cliente nuevo una sola vez; la vuelta siguiente no escribe', async () => {
    const a = armar({ bps: [bp(1)] });
    expect(await a.run()).toMatchObject({ ok: true, nuevos: 1 });
    expect(a.fichas.n0).toMatchObject({ cardCodeSap: 'C1', provincia: 'PROVINCIA X' });
    expect(await a.run()).toMatchObject({ ok: true, nuevos: 0, actualizados: 0 });
    expect(a.escrituras).toHaveLength(1);
    expect(a.leidas.todas).toBe(1);
  });

  it('no pisa lo que se editó en la app si SAP no cambió', async () => {
    const a = armar({ bps: [bp(1)] });
    await a.run();
    a.fichas.n0.localidad = 'Editada a mano';
    await a.run();
    expect(a.fichas.n0.localidad).toBe('Editada a mano');
  });

  it('actualiza cuando SAP cambió', async () => {
    const bps = [bp(1)];
    const a = armar({ bps });
    await a.run();
    bps[0] = bp(1, { City: 'Otra Ciudad' });
    expect(await a.run()).toMatchObject({ actualizados: 1 });
    expect(a.fichas.n0.localidad).toBe('Otra Ciudad');
  });

  it('ignora clientes que no son de pesca sin leer fichas', async () => {
    const a = armar({ bps: [bp(1, { U_DIVISION: 'BIKE' })] });
    expect(await a.run()).toMatchObject({ ok: true, nuevos: 0, revisados: 1 });
    expect(a.leidas).toEqual({ consultadas: 0, todas: 0 });
  });

  it.each([
    ['clientes', { status: 401 }],
    ['provincias', { estados: 500 }],
  ])('si SAP falla al traer %s no escribe y descarta la sesión', async (_n, falla) => {
    const a = armar({ bps: [bp(1)], ...falla });
    expect(await a.run()).toMatchObject({ ok: false });
    expect(a.escrituras).toHaveLength(0);
    expect(a.releaseSession).toHaveBeenCalledWith(expect.anything(), false);
    expect(a.docs[CLIENTES_STATE_DOC]).toBeUndefined();
  });

  it('si el botón manual está corriendo, se saltea', async () => {
    const lock = { holder: 'otro', owner: 'manual', expiresAt: AHORA + 60000 };
    const a = armar({ bps: [bp(1)], cfg: { 'app_config/bp_sync_lock': lock } });
    expect(await a.run()).toMatchObject({ ok: true, omitida: true });
    expect(a.fetchMock).not.toHaveBeenCalled();
  });

  it('libera el lock al terminar', async () => {
    const a = armar();
    await a.run();
    expect(a.docs['app_config/bp_sync_lock']).toBeUndefined();
  });
});

describe('calcularDesde', () => {
  it('pide desde ayer, o desde antes si estuvo caída', () => {
    expect(calcularDesde(AHORA, AHORA)).toBe('2026-01-04');
    expect(calcularDesde(AHORA, Date.parse('2026-01-01T12:00:00Z'))).toBe('2025-12-31');
  });
});
