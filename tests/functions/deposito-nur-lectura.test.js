// Depósito NUR: pedir la planilla a Google y avisar si deja de leerse.
import { describe, expect, it, vi } from 'vitest';
import { leerPlanilla, letra, MAX_FILAS } from '../../functions/core/deposito-nur-sheets-client.js';
import { AVISO, vigilarDeposito } from '../../functions/core/deposito-nur-vigia-core.js';
import { firestore } from './planner-sync-fakes.js';

const BLOQUES = ['', '', '', '', '', 'STATUS SISTEMA', '', 'CIC'];
const TITULOS = [
  'Categoría',
  'Numero Pedido',
  'CUIT',
  'Razón social',
  'Fecha y hora recepción',
  'Estado',
  'Fecha',
  'Fecha conforme',
];
const SEGUIMIENTO = [
  BLOQUES,
  TITULOS,
  ['F', 100001, '20-1', 'CLIENTE X', 46378, 'PREPARADO', '', ''],
  ['F', 100002, '20-2', 'CLIENTE Y', 46378, 'DESPACHADO', '', ''],
  ['F', 'roto', '20-3', 'CLIENTE Z', 46378, 'PENDIENTE', '', ''],
];
const ENTREGAS = [
  ['Remito', 'Despacho inicial', 'Entrega final', 'Transportista final'],
  [100002, 46379, '', 'EXPRESO'],
];
const num = (l) => [...l].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Google de mentira: entrega solo los rangos que se piden. */
function google({
  seguimiento = SEGUIMIENTO,
  entregas = ENTREGAS,
  estado = 200,
  cuenta = 200,
} = {}) {
  const pedidos = [];
  const hojas = { Seguimiento: seguimiento, 'Datos Entregas': entregas };
  const fetch = vi.fn(async (u, init = {}) => {
    const url = new URL(u);
    pedidos.push({ url, init });
    if (url.hostname === 'metadata.google.internal')
      return new Response('{"access_token":"propio"}');
    if (url.hostname === 'iamcredentials.googleapis.com') {
      return new Response('{"accessToken":"lector"}', { status: cuenta });
    }
    if (estado !== 200) return new Response('{}', { status: estado });
    const valueRanges = url.searchParams.getAll('ranges').map((r) => {
      const [, hoja, desde, hasta] = /^'([^']+)'!(.+):(.+)$/.exec(r);
      const filas = hojas[hoja];
      if (/^\d+$/.test(desde)) return { range: r, values: filas.slice(desde - 1, hasta) };
      const [, col, f] = /^([A-Z]+)(\d+)$/.exec(desde);
      const valores = filas.slice(f - 1).map((x) => x[num(col)] ?? '');
      return { range: r, values: valores.length ? [valores] : undefined };
    });
    return new Response(JSON.stringify({ valueRanges }));
  });
  return { fetch, pedidos };
}
const leer = (g) =>
  leerPlanilla({ fetch: g.fetch, planillaId: 'PLANILLA', cuenta: 'lector@x.test' });

describe('leerPlanilla', () => {
  it('une las dos hojas y numera las filas como en la planilla', async () => {
    const { remitos, avisos } = await leer(google());
    expect(remitos.get('100001').salida.estado).toBe('preparado');
    expect(remitos.get('100002')).toMatchObject({
      transportista: 'EXPRESO',
      salida: { estado: 'despachado' },
    });
    expect(avisos).toEqual([{ fila: 5, motivo: 'remito ilegible' }]);
  });
  it('no pide las columnas con datos del cliente', async () => {
    const g = google();
    await leer(g);
    const rangos = g.pedidos.at(-1).url.searchParams.getAll('ranges');
    expect(rangos).toHaveLength(10);
    expect(rangos.some((r) => /'Seguimiento'![CD]\d/.test(r))).toBe(false);
  });
  it('usa solo permiso de lectura y nada más que GET sobre la planilla', async () => {
    const g = google();
    await leer(g);
    const cuenta = g.pedidos.find((p) => p.url.hostname === 'iamcredentials.googleapis.com');
    expect(JSON.parse(cuenta.init.body).scope).toEqual([
      'https://www.googleapis.com/auth/spreadsheets.readonly',
    ]);
    for (const p of g.pedidos.filter((x) => x.url.hostname === 'sheets.googleapis.com')) {
      expect(p.init.method || 'GET').toBe('GET');
      expect(p.init.headers.Authorization).toBe('Bearer lector');
    }
  });
  it.each([
    ['acceso denegado', { estado: 403 }, 'sin permiso para leer la planilla'],
    ['no existe', { estado: 404 }, 'no se encontró la planilla'],
    ['falta una hoja', { estado: 400 }, 'falta una hoja'],
    ['Google caído', { estado: 500 }, 'Google respondió 500'],
    ['cuenta sin permiso', { cuenta: 403 }, 'cuenta de lectura: 403'],
  ])('%s', async (_n, op, mensaje) => {
    await expect(leer(google(op))).rejects.toThrow(mensaje);
  });
  it('si falta una columna dice cuál y no pide datos', async () => {
    const g = google({ seguimiento: [BLOQUES, TITULOS.with(1, 'Nro')] });
    await expect(leer(g)).rejects.toThrow('Seguimiento: falta "Numero Pedido"');
    expect(g.pedidos.filter((p) => p.url.hostname === 'sheets.googleapis.com')).toHaveLength(1);
  });
  it('Datos Entregas sin remitos es un error', async () => {
    await expect(leer(google({ entregas: [ENTREGAS[0]] }))).rejects.toThrow(
      'Datos Entregas: vino sin remitos'
    );
  });
  it('más filas que el tope es un error', async () => {
    const muchas = [
      BLOQUES,
      TITULOS,
      ...Array.from({ length: MAX_FILAS + 1 }, () => ['F', 100001]),
    ];
    await expect(leer(google({ seguimiento: muchas }))).rejects.toThrow('demasiadas filas');
  });
  it('letra', () =>
    expect([0, 25, 26, 701, 702].map(letra)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']));
});

describe('vigilarDeposito', () => {
  const FLAGS = 'app_config/feature_flags';
  const armar = (ultimaOk, encendido = true) =>
    firestore({
      [FLAGS]: { deposito_nur_lectura_enabled: encendido },
      'app_config/sync_status': { syncs: { depositoNur: { ultimaOk, error: 'falta una hoja' } } },
      'remitos_nur/_config': { avisarA: ['quien@x.test'] },
    });
  const vigilar = (db, ahora, enviar = vi.fn()) =>
    vigilarDeposito({ db, enviar, now: () => Date.parse(ahora) }).then((r) => ({ r, enviar }));

  it('avisa una sola vez por corte', async () => {
    const db = armar('2026-12-23T13:00:00.000Z');
    expect((await vigilar(db, '2026-12-23T13:50:00Z')).enviar).not.toHaveBeenCalled();
    const { enviar } = await vigilar(db, '2026-12-23T14:20:00Z');
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar.mock.calls[0][0]).toMatchObject({ to: ['quien@x.test'] });
    expect(enviar.mock.calls[0][0].text).toContain('falta una hoja');
    expect((await vigilar(db, '2026-12-23T18:00:00Z')).enviar).not.toHaveBeenCalled();
  });
  it('un corte nuevo vuelve a avisar', async () => {
    const db = armar('2026-12-23T13:00:00.000Z');
    await vigilar(db, '2026-12-23T14:20:00Z');
    db.datos.get('app_config/sync_status').syncs.depositoNur.ultimaOk = '2026-12-23T15:00:00.000Z';
    expect((await vigilar(db, '2026-12-23T16:30:00Z')).enviar).toHaveBeenCalledTimes(1);
  });
  it('de noche y el domingo no avisa, y ese tiempo no cuenta', async () => {
    const db = armar('2026-12-19T22:50:00.000Z'); // sábado 19:50
    expect((await vigilar(db, '2026-12-20T02:00:00Z')).enviar).not.toHaveBeenCalled();
    expect((await vigilar(db, '2026-12-20T15:00:00Z')).enviar).not.toHaveBeenCalled(); // domingo
    expect((await vigilar(db, '2026-12-21T11:30:00Z')).enviar).not.toHaveBeenCalled(); // lunes 8:30
    expect((await vigilar(db, '2026-12-21T12:00:00Z')).enviar).toHaveBeenCalledTimes(1); // lunes 9:00
  });
  it('apagado no avisa', async () => {
    const db = armar('2026-12-23T13:00:00.000Z', false);
    expect((await vigilar(db, '2026-12-23T18:00:00Z')).enviar).not.toHaveBeenCalled();
  });
  it('si nunca leyó, cuenta desde que se prendió', async () => {
    const db = armar(undefined);
    expect((await vigilar(db, '2026-12-23T13:00:00Z')).enviar).not.toHaveBeenCalled();
    expect((await vigilar(db, '2026-12-23T14:30:00Z')).enviar).toHaveBeenCalledTimes(1);
  });
  it('si nunca leyó, tampoco repite el mail', async () => {
    const db = armar(undefined);
    const enviar = vi.fn();
    for (const h of ['13:00', '14:30', '15:00', '16:30', '17:00', '19:00']) {
      await vigilar(db, `2026-12-23T${h}:00Z`, enviar);
    }
    expect(enviar).toHaveBeenCalledTimes(1);
  });
  it('al volver a prenderla cuenta desde ese momento', async () => {
    const db = armar('2026-12-16T13:00:00.000Z', false);
    await vigilar(db, '2026-12-23T12:30:00Z');
    db.datos.get(FLAGS).deposito_nur_lectura_enabled = true;
    expect((await vigilar(db, '2026-12-23T13:00:00Z')).enviar).not.toHaveBeenCalled();
    expect((await vigilar(db, '2026-12-23T13:30:00Z')).enviar).not.toHaveBeenCalled();
    expect((await vigilar(db, '2026-12-23T14:30:00Z')).enviar).toHaveBeenCalledTimes(1);
  });
  it('si el mail falla, lo reintenta', async () => {
    const db = armar('2026-12-23T13:00:00.000Z');
    const falla = vi.fn().mockRejectedValue(new Error('smtp'));
    await expect(vigilar(db, '2026-12-23T14:20:00Z', falla)).rejects.toThrow('smtp');
    expect(db.datos.has(AVISO)).toBe(false);
    expect((await vigilar(db, '2026-12-23T14:50:00Z')).enviar).toHaveBeenCalledTimes(1);
  });
});
