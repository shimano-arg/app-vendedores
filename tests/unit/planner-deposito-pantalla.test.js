// Columna Depósito en el tablero: apagada no cambia nada; prendida, seis columnas.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AHORA, ESPERA, PEDIDOS } from '../fixtures/planner-deposito/pedidos.js';
import { armarTablero, leerColumnas } from './helpers/planner-tablero.js';

const ANTES = JSON.parse(
  readFileSync('tests/fixtures/planner-deposito/tablero-antes.json', 'utf8')
);
const LLEGO = '2026-12-21T15:00:00.000Z';
const envio = (remito, estado, x = {}) => ({
  remito,
  estado,
  recibidoEl: LLEGO,
  despachadoEl: null,
  entregadoEl: null,
  pendiente: true,
  ...x,
});
const salio = (remito) =>
  envio(remito, 'despachado', { despachadoEl: '2026-12-22T03:00:00.000Z', pendiente: false });
const con = (envios) =>
  PEDIDOS.map((p) => (envios[p.id] ? { ...p, depositoNur: envios[p.id] } : p));

beforeEach(() => vi.useFakeTimers({ now: new Date(AHORA) }));
afterEach(() => vi.useRealTimers());

function tablero(envios = {}, { prendido = true, ultimaOk = AHORA } = {}) {
  const t = armarTablero({ pedidos: con(envios), espera: ESPERA });
  t.window.plannerDeposito = { activo: prendido, ultimaOk };
  return t;
}
const columnas = (t) => Object.fromEntries(leerColumnas(t.pintar()).map((c) => [c.clave, c]));
const tarjeta = (col, id) =>
  col.html.split('<div class="planner-card ').find((x) => x.includes(`data-pedido-id="${id}"`)) ||
  '';

describe('apagada', () => {
  it.each([
    ['sin datos de NUR', {}],
    [
      'con datos de NUR ya cargados',
      { fact1: [envio('1', 'preparado')], cobr1: [envio('2', 'pendiente')] },
    ],
  ])('%s: el tablero y el historial son idénticos a los de antes', (_n, envios) => {
    const t = tablero(envios, { prendido: false });
    expect(t.pintar()).toBe(ANTES.mes);
    t.ev("plannerMonthFilter = 'all'");
    expect(t.pintar()).toBe(ANTES.todos);
    expect(con(envios).map((p) => t.ev('renderPlannerModalHistorial')(p))).toEqual(ANTES.hist);
  });
});

describe('prendida', () => {
  it('sin envíos cargados solo agrega la columna vacía', () => {
    const c = columnas(tablero());
    expect(Object.keys(c)).toEqual([
      'lista_espera',
      'oferta',
      'ordenes',
      'facturar',
      'deposito',
      'cobrado',
    ]);
    expect(c.deposito).toMatchObject({ cantidad: 0, subtotal: 0 });
    expect(c.facturar.cantidad).toBe(2);
  });
  it('mueve lo que no salió, con el importe facturado, y nada se pierde ni se duplica', () => {
    const t = tablero({
      fact1: [envio('1', 'preparado')],
      cobr22: [envio('2', 'pendiente')],
      cobr1: [salio('3')],
    });
    const c = columnas(t);
    expect(c.deposito.pedidos.sort()).toEqual(['cobr22', 'fact1']);
    expect(c.deposito.subtotal).toBe(900 + 600); // cobr22: lo facturado, no lo cobrado
    expect(c.facturar.pedidos).toEqual(['fact333']);
    expect(c.cobrado.pedidos.sort()).toEqual(['cobr1', 'cobr333']);
  });
  it('muestra los de otro mes solo en Depósito', () => {
    expect(columnas(tablero({ fact22: [envio('1', 'preparado')] })).deposito.pedidos).toEqual([
      'fact22',
    ]);
    expect(columnas(tablero({ fact22: [salio('1')] })).facturar.pedidos).not.toContain('fact22');
  });
  it('los filtros de cliente siguen activos en Depósito', () => {
    const t = tablero({ fact1: [envio('1', 'preparado')], fact333: [envio('2', 'preparado')] });
    t.ev("plannerClientFilter = 'fact333'");
    expect(columnas(t).deposito.pedidos).toEqual(['fact333']);
  });
  it.each([
    ['pendiente', 'Pendiente'],
    ['preparado', 'Preparado'],
    ['listo_retirar', 'Listo para retirar'],
  ])('etiqueta %s', (estado, texto) => {
    const c = columnas(tablero({ fact1: [envio('1', estado)] }));
    expect(tarjeta(c.deposito, 'fact1')).toContain(`>${texto}</span>`);
  });
  it('estado desconocido: en Depósito y sin etiqueta', () => {
    const c = columnas(tablero({ fact1: [envio('1', null)] }));
    expect(tarjeta(c.deposito, 'fact1')).not.toMatch(/planner-badge-nur/);
  });
  it('Facturado muestra Despachado con fecha o Entregado; Cobrado, nada', () => {
    const c = columnas(
      tablero({
        fact1: [salio('1')],
        fact333: [envio('2', 'entregado', { entregadoEl: LLEGO, pendiente: false })],
        cobr1: [salio('3')],
      })
    );
    expect(tarjeta(c.facturar, 'fact1')).toContain('>Despachado 22/12</span>');
    expect(tarjeta(c.facturar, 'fact333')).toContain('>Entregado</span>');
    expect(tarjeta(c.cobrado, 'cobr1')).not.toContain('Despachado');
  });
  it('con varios envíos muestra el más atrasado', () => {
    const c = columnas(
      tablero({ fact1: [salio('1'), envio('2', 'listo_retirar'), envio('3', 'pendiente')] })
    );
    expect(tarjeta(c.deposito, 'fact1')).toContain('>Pendiente</span>');
  });
  it.each([
    ['cobr1', '>Cobrado</span>'],
    ['cobr22', '>Cobrado en parte</span>'],
    ['cobr333', '>Cobrado</span>'],
  ])('marca de cobro en %s', (id, marca) => {
    expect(tarjeta(columnas(tablero({ [id]: [envio('1', 'preparado')] })).deposito, id)).toContain(
      marca
    );
  });
  it('sin cobrar no lleva marca de cobro', () => {
    const c = columnas(tablero({ fact1: [envio('1', 'preparado')] }));
    expect(tarjeta(c.deposito, 'fact1')).not.toContain('Cobrado');
  });
  it('dato viejo: dice de cuándo es', () => {
    const c = columnas(
      tablero({ fact1: [envio('1', 'preparado')] }, { ultimaOk: '2026-12-23T13:10:00.000Z' })
    );
    expect(tarjeta(c.deposito, 'fact1')).toContain('>Preparado · según NUR al 23/12 10:10</span>');
  });
  it('días en el depósito, desde la recepción', () => {
    const c = columnas(tablero({ fact1: [envio('1', 'preparado')] }));
    expect(c.deposito.html).toContain('⏱ 2d');
    expect(tarjeta(c.deposito, 'fact1')).toContain('21/12 · 2d');
  });
  it('los pedidos juntos de Pendiente de facturar no cambian', () => {
    const c = columnas(tablero({ orden1: [envio('1', 'preparado')] }));
    expect(c.deposito.cantidad).toBe(0);
    expect(c.ordenes.cantidad).toBe(2);
  });
  it('escapa lo que venga de la planilla', () => {
    const t = tablero({ fact1: [envio('<img src=x>', 'preparado')] });
    t.ev("openPlannerCardModal('fact1')");
    const html = t.elemento('planner-modal-body').innerHTML;
    expect(html).toContain('Remito &lt;img');
    expect(html).not.toContain('<img');
  });
  it('el detalle lista todos los envíos', () => {
    const t = tablero({ fact1: [salio('100001'), envio('100002', null)] });
    t.ev("openPlannerCardModal('fact1')");
    const html = t.elemento('planner-modal-body').innerHTML;
    expect(html).toContain('Remito 100001');
    expect(html).toContain('llegó 21/12 · salió 22/12');
    expect(html).toContain('Remito 100002');
    expect(html).toContain('Sin estado informado');
  });
  it('el historial suma una fila aparte y no cambia el botón de reenviar', () => {
    const p = { ...PEDIDOS.find((x) => x.id === 'fact1'), depositoNur: [envio('1', 'preparado')] };
    const html = tablero().ev('renderPlannerModalHistorial')(p);
    expect(html).toMatch(/En depósito[\s\S]*2d/);
    expect(html).toContain('columna actual (Facturado)');
  });
});

describe('arrastre', () => {
  const evento = (dataset) => ({
    preventDefault: vi.fn(),
    dataTransfer: { setData: vi.fn() },
    currentTarget: { dataset, classList: { add: vi.fn(), remove: vi.fn() } },
  });
  it('la tarjeta de Depósito no se arrastra; las demás sí', () => {
    const c = columnas(tablero({ fact1: [envio('1', 'preparado')] }));
    expect(tarjeta(c.deposito, 'fact1')).toContain('draggable="false"');
    expect(tarjeta(c.facturar, 'fact333')).toContain('draggable="true"');
  });
  it('aunque el navegador inicie el arrastre, se corta', () => {
    const t = tablero();
    const ev = evento({ pedidoId: 'fact1', column: 'deposito' });
    t.ev('onPlannerCardDragStart')(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(t.ev('plannerDragged')).toBe(null);
  });
  it('no se puede soltar nada en Depósito', async () => {
    const t = tablero();
    t.ev('onPlannerCardDragStart')(evento({ pedidoId: 'fact1', column: 'facturar' }));
    await t.ev('onPlannerColDrop')(evento({ col: 'deposito' }));
    expect(t.avisos).toEqual([
      'La columna Depósito es automática: se llena con lo que informa el depósito de NUR.',
    ]);
  });
});

describe('interruptor en vivo', () => {
  function conectar() {
    const t = armarTablero({ pedidos: con({ fact1: [envio('1', 'preparado')] }) });
    const s = { corte: vi.fn() };
    const lecturas = vi.fn(async () => ({
      data: () => ({ syncs: { depositoNur: { ultimaOk: '2026-12-23T13:10:00.000Z' } } }),
    }));
    t.window.db = {
      doc: (ruta) =>
        ruta.endsWith('feature_flags')
          ? {
              onSnapshot: (f) => {
                s.avisar = (d) => f({ data: () => d });
                return s.corte;
              },
            }
          : { get: lecturas },
    };
    t.ev('_plannerEscucharDeposito(window.db)');
    return {
      t,
      s,
      lecturas,
      n: () => leerColumnas(t.elemento('planner-kanban-root').innerHTML).length,
    };
  }
  it('prende y apaga sin recargar', async () => {
    const { t, s, lecturas, n } = conectar();
    s.avisar(undefined);
    expect(lecturas).not.toHaveBeenCalled(); // apagada no lee nada más
    s.avisar({ planner_deposito_enabled: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(n()).toBe(6);
    expect(t.elemento('planner-kanban-root').innerHTML).toContain('según NUR al 23/12 10:10');
    s.avisar({ planner_deposito_enabled: false });
    expect(n()).toBe(5);
  });
  it('relee la hora cada 10 minutos y deja de hacerlo al salir', async () => {
    const { t, s, lecturas } = conectar();
    s.avisar({ planner_deposito_enabled: true });
    await vi.advanceTimersByTimeAsync(20 * 60000);
    expect(lecturas).toHaveBeenCalledTimes(3);
    t.ev('unsubPlannerDeposito')();
    await vi.advanceTimersByTimeAsync(60 * 60000);
    expect(lecturas).toHaveBeenCalledTimes(3);
    expect(s.corte).toHaveBeenCalled();
  });
});

describe('cálculos', () => {
  const { datoViejo, tiempoEnDeposito } = armarTablero().ev('_plannerNur');
  it('dato viejo no cuenta la noche ni el domingo', () => {
    expect(datoViejo('2026-12-19T22:55:00.000Z', Date.parse('2026-12-21T11:30:00.000Z'))).toBe('');
    expect(datoViejo('2026-12-19T22:55:00.000Z', Date.parse('2026-12-21T12:10:00.000Z'))).toBe(
      'según NUR al 19/12 19:55'
    );
    expect(datoViejo(null, Date.parse(AHORA))).toBe('');
  });
  it('tiempo en depósito: hasta ahora si queda algo, hasta la salida si no', () => {
    const ms = Date.parse(AHORA);
    expect(tiempoEnDeposito({ depositoNur: [envio('1', 'preparado')] }, ms)).toBe(2 * 86400000);
    expect(tiempoEnDeposito({ depositoNur: [salio('1')] }, ms)).toBe(12 * 3600000);
    expect(tiempoEnDeposito({}, ms)).toBe(null);
  });
});
