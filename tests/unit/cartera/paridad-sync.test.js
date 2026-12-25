// Control del paso 1: la versión original en JavaScript (congelada) y la nueva
// en TypeScript dan exactamente la misma salida con los mismos datos.
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as compilada from '../../../functions/compilado/cartera-sync.js';
import * as nueva from '../../../functions/src/cartera-sync';
import * as original from '../../fixtures/cartera-original/cartera-vendor-core.js';
import { FILAS } from '../../fixtures/cartera-original/filas.js';

/** Firestore de mentira que anota cada operación en orden. */
function firestoreFalso(existentes) {
  const ops = [];
  const batch = () => {
    const propias = [];
    return {
      set: (ref, data) => propias.push(['set', ref.id, data]),
      delete: (ref) => propias.push(['delete', ref.id]),
      commit: async () => ops.push(['commit', propias]),
    };
  };
  const collection = (nombre) => ({
    doc: (id) => ({ id, nombre }),
    get: async () => {
      ops.push(['get', nombre]);
      return {
        forEach: (cb) => {
          for (const id of existentes) cb({ id, ref: { id } });
        },
      };
    },
  });
  return { ops, batch, collection };
}

async function correr(modulo, filas, existentes) {
  const fbDb = firestoreFalso(existentes);
  const consultas = [];
  const logs = [];
  const resultado = await modulo.handleSyncCarteraVendor({
    fbDb,
    bqClient: {
      query: async (sql) => {
        consultas.push(sql);
        return [filas];
      },
    },
    log: (...a) => logs.push(a),
  });
  return { resultado, ops: fbDb.ops, consultas, logs };
}

beforeEach(() => {
  vi.useFakeTimers();
  // 02:30 UTC del 26 = 23:30 del 25 en Argentina: prueba también el cambio de día.
  vi.setSystemTime(new Date('2026-12-26T02:30:00Z'));
});
afterEach(() => vi.useRealTimers());

describe.each([
  ['fuente TypeScript', nueva],
  ['compilada en functions/compilado', compilada],
])('proceso de las 4 AM: original contra %s', (_n, modulo) => {
  it.each([
    ['casos raros', FILAS, ['VENDEDOR A', 'YA NO ESTÁ']],
    ['sin filas', [], ['VENDEDOR A']],
    ['sin documentos previos', FILAS, []],
  ])(
    '%s: mismas escrituras, borrados, consulta, registros y resumen',
    async (_c, filas, previos) => {
      const a = await correr(original, filas, previos);
      const b = await correr(modulo, filas, previos);
      expect(b).toStrictEqual(a);
      expect(b.resultado.snapshotDate).toBe('2026-12-25');
    }
  );

  it('300 combinaciones al azar de contadores y filas', () => {
    const dias = fc.option(fc.integer({ min: -400, max: 4000 }), { nil: null });
    const fecha = fc.constantFrom(null, undefined, '2026-01-02', { value: '2026-03-04' }, 7);
    const monto = fc.constantFrom(null, undefined, 0, -0.4, -1500, '12.5', 'x', 9e9);
    const fila = fc.record(
      {
        client_name: fc.option(fc.string(), { nil: null }),
        cli_tipo: fc.constantFrom('A', 'B', null),
        ultima_visita_presencial: fecha,
        ultimo_contacto: fecha,
        ultima_compra: fecha,
        dias_sin_visita_presencial: dias,
        dias_sin_contacto: dias,
        dias_sin_compra: dias,
        facturado_12m: monto,
        deuda_abierta: monto,
      },
      { requiredKeys: [] }
    );
    fc.assert(
      fc.property(fc.array(fila, { maxLength: 30 }), (filas) => {
        const a = filas.map(original.normalizeClienteRow);
        const b = filas.map(modulo.normalizeClienteRow);
        expect(b).toStrictEqual(a);
        expect(modulo.computeCounts(b)).toStrictEqual(original.computeCounts(a));
      }),
      { numRuns: 300 }
    );
  });

  it('si BigQuery falla, no escribe ni borra nada y el error sigue de largo', async () => {
    const fbDb = firestoreFalso(['VENDEDOR A']);
    const bqClient = { query: async () => Promise.reject(new Error('bq')) };
    await expect(modulo.handleSyncCarteraVendor({ fbDb, bqClient })).rejects.toThrow('bq');
    expect(fbDb.ops).toEqual([]);
  });
});
