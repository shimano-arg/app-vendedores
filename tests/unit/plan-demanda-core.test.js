// @ts-check
import { describe, expect, it } from 'vitest';
import {
  calcularSugerencia,
  fechaLlegadaOC,
  mesesHorizonte,
  normalizarVendorKey,
  plazoSugerido,
  sumarMeses,
} from '../../functions/core/plan-demanda-core.js';

describe('normalizarVendorKey', () => {
  it('pasa a mayúsculas y cambia espacios por guion bajo', () => {
    expect(normalizarVendorKey('Vendedor  Uno ')).toBe('VENDEDOR_UNO');
  });
  it('saca las tildes', () => {
    expect(normalizarVendorKey('Vendédor Dós')).toBe('VENDEDOR_DOS');
  });
  it('deja igual una clave ya normalizada', () => {
    expect(normalizarVendorKey('VENDEDOR_UNO')).toBe('VENDEDOR_UNO');
  });
  it('vacío para nulos', () => {
    expect(normalizarVendorKey(null)).toBe('');
  });
});

describe('sumarMeses y mesesHorizonte', () => {
  it('suma y resta cruzando el año', () => {
    expect(sumarMeses('2026-12', 1)).toBe('2027-01');
    expect(sumarMeses('2027-02', -4)).toBe('2026-10');
    expect(sumarMeses('2026-12', -12)).toBe('2025-12');
  });
  it('12 meses desde el mes siguiente', () => {
    const m = mesesHorizonte('2026-12-20', 12);
    expect(m).toHaveLength(12);
    expect(m[0]).toBe('2027-01');
    expect(m[11]).toBe('2027-12');
  });
  it('el último día del año no se corre de mes', () => {
    expect(mesesHorizonte('2026-12-31', 2)).toEqual(['2027-01', '2027-02']);
  });
});

describe('fechaLlegadaOC', () => {
  it('la fecha prometida válida gana', () => {
    expect(fechaLlegadaOC({ U_proDate: '2027-03-10T00:00:00Z', U_reqDate: '2027-02-01' })).toBe(
      '2027-03-10'
    );
  });
  it('el 25/12/2028 es relleno: pasa a la fecha pedida', () => {
    expect(fechaLlegadaOC({ U_proDate: '2028-12-25', U_reqDate: '2027-02-01' })).toBe('2027-02-01');
  });
  it('un texto raro se saltea', () => {
    expect(fechaLlegadaOC({ U_proDate: 'abc', ShipDate: '2027-01-15' })).toBe('2027-01-15');
  });
  it('sin fechas da null', () => {
    expect(fechaLlegadaOC({})).toBeNull();
  });
});

describe('plazoSugerido', () => {
  const l = (/** @type {string} */ docDate, /** @type {string|null} */ reqDate) => ({
    docDate,
    reqDate,
  });
  it('mediana de 3, 4 y 5 meses', () => {
    expect(
      plazoSugerido([
        l('2026-01-10', '2026-04-01'),
        l('2026-01-10', '2026-05-01'),
        l('2026-01-10', '2026-06-01'),
      ])
    ).toBe(4);
  });
  it('con cantidad par redondea hacia arriba', () => {
    expect(plazoSugerido([l('2026-01-10', '2026-03-01'), l('2026-01-10', '2026-06-01')])).toBe(4);
  });
  it('sin fecha pedida da null', () => {
    expect(plazoSugerido([l('2026-01-10', null)])).toBeNull();
  });
  it('ignora diferencias negativas', () => {
    expect(plazoSugerido([l('2026-05-10', '2026-03-01'), l('2026-01-10', '2026-04-01')])).toBe(3);
  });
});

describe('calcularSugerencia', () => {
  const ejemplo = () =>
    calcularSugerencia({
      meses: mesesHorizonte('2026-12-20', 12),
      planeado: {
        '2027-02': 8,
        '2027-08': 10,
        '2027-09': 45,
        '2027-10': 20,
        '2027-11': 10,
        '2027-12': 25,
      },
      stockLibre: 18,
      llegadas: [
        { fecha: '2027-07-15', uds: 12 },
        { fecha: '2027-10-10', uds: 20 },
      ],
      hoy: '2026-12-20',
      plazoMeses: 4,
    });
  const fila = (/** @type {any} */ r, /** @type {string} */ mes) =>
    r.filas.find((/** @type {any} */ f) => f.mes === mes);

  it('ejemplo del diseño 5.2: sugeridos y total', () => {
    const r = ejemplo();
    const esperado = { '2027-09': 33, '2027-10': 20, '2027-12': 15 };
    for (const f of r.filas) {
      expect(f.sugerido, f.mes).toBe(/** @type {any} */ (esperado)[f.mes] ?? 0);
    }
    expect(r.total).toBe(68);
  });
  it('ejemplo del diseño 5.2: disponible antes de cada mes', () => {
    const r = ejemplo();
    expect(fila(r, '2027-02').disponible).toBe(18);
    expect(fila(r, '2027-09').disponible).toBe(30);
    expect(fila(r, '2027-10').disponible).toBe(30);
    expect(fila(r, '2027-11').disponible).toBe(50);
  });
  it('ejemplo del diseño 5.2: tarde y pedir antes de', () => {
    const r = ejemplo();
    expect(fila(r, '2027-02').tarde).toBe(true);
    expect(fila(r, '2027-03').tarde).toBe(false);
    expect(fila(r, '2027-04').tarde).toBe(false);
    expect(fila(r, '2027-08').tarde).toBe(false);
    expect(fila(r, '2027-02').pedirAntesDe).toBe('2026-10');
    expect(fila(r, '2027-08').pedirAntesDe).toBe('2027-04');
  });
  it('una llegada tardía después de un faltante no lo tapa', () => {
    const r = calcularSugerencia({
      meses: mesesHorizonte('2026-12-20', 12),
      planeado: { '2027-03': 50 },
      stockLibre: 0,
      llegadas: [{ fecha: '2027-06-01', uds: 50 }],
      hoy: '2026-12-20',
      plazoMeses: null,
    });
    expect(fila(r, '2027-03').sugerido).toBe(50);
    expect(r.total).toBe(50);
  });
  it('lo que llega el día 1 cuenta para el mes siguiente', () => {
    const r = calcularSugerencia({
      meses: mesesHorizonte('2026-12-20', 12),
      planeado: { '2027-03': 50 },
      stockLibre: 0,
      llegadas: [{ fecha: '2027-06-01', uds: 50 }],
      hoy: '2026-12-20',
      plazoMeses: null,
    });
    expect(fila(r, '2027-06').disponible).toBe(0);
    expect(fila(r, '2027-07').disponible).toBe(50);
  });
  it('sin plazo nunca es tarde', () => {
    const r = calcularSugerencia({
      meses: mesesHorizonte('2026-12-20', 12),
      planeado: { '2027-01': 5 },
      stockLibre: 0,
      llegadas: [],
      hoy: '2026-12-20',
      plazoMeses: null,
    });
    for (const f of r.filas) {
      expect(f.tarde).toBe(false);
      expect(f.pedirAntesDe).toBeNull();
    }
  });
  it('una llegada sin fecha no suma y se informa aparte', () => {
    const r = calcularSugerencia({
      meses: mesesHorizonte('2026-12-20', 12),
      planeado: { '2027-05': 10 },
      stockLibre: 0,
      llegadas: [{ fecha: null, uds: 7 }],
      hoy: '2026-12-20',
      plazoMeses: null,
    });
    expect(r.sinFecha).toBe(7);
    expect(fila(r, '2027-12').disponible).toBe(0);
    expect(r.total).toBe(10);
  });
  it('propiedad: nunca negativo y el total es el faltante máximo', () => {
    let semilla = 12345;
    const azar = (/** @type {number} */ n) => {
      semilla = (semilla * 1103515245 + 12345) % 2147483648;
      return semilla % n;
    };
    const meses = mesesHorizonte('2026-12-20', 12);
    for (let i = 0; i < 200; i++) {
      /** @type {Record<string, number>} */
      const planeado = {};
      for (const m of meses) if (azar(3) === 0) planeado[m] = azar(60);
      const llegadas = Array.from({ length: azar(4) }, () => ({
        fecha: `2027-${String(1 + azar(12)).padStart(2, '0')}-${String(1 + azar(28)).padStart(2, '0')}`,
        uds: azar(80),
      }));
      const r = calcularSugerencia({
        meses,
        planeado,
        stockLibre: azar(50),
        llegadas,
        hoy: '2026-12-20',
        plazoMeses: azar(2) ? null : azar(8),
      });
      for (const f of r.filas) expect(f.sugerido).toBeGreaterThanOrEqual(0);
      expect(r.total).toBe(Math.max(0, ...r.filas.map((f) => f.acumulado - f.disponible)));
    }
  });
});
