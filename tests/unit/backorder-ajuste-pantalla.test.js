// +/− de Backorder en la computadora: qué camino usa cada rol.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8').replace(/\r\n/g, '\n');
const desde = html.indexOf('var _adjustAsigLock = new Set();');
const inicio = html.indexOf('window._adjustAsigQty = async function', desde);
const codigo = html.slice(desde, html.indexOf('\n};\n', inicio) + 3);

function pantalla({ rol, modo = 'urgente', state = 'BO', respuesta = { ok: true }, falla }) {
  const lines = [{ code: 'SKU1', state, qty: 3, qtyOpen: 3 }];
  const servidor = vi.fn(async () => ({ data: respuesta }));
  const directo = vi.fn(async () => {
    if (falla) throw falla;
  });
  const alert = vi.fn();
  const w = {
    redistributeAsigLine: () => ({ ok: true, newLines: lines, delta: 1 }),
    getStockRealmenteDisponible: () => 10,
    matchMedia: () => ({ matches: false }),
  };
  const fbDb = {
    collection: () => ({
      doc: () => ({
        get: async () => ({ exists: true, data: () => ({ lines }) }),
        update: directo,
      }),
    }),
  };
  const firebase = { app: () => ({ functions: () => ({ httpsCallable: () => servidor }) }) };
  const document = { body: { classList: { contains: () => false } } };
  const consola = { log() {}, error() {} };
  new Function(
    ...['window', 'fbDb', 'firebase', 'document', 'alert', 'confirm', 'console'],
    ...['userRole', 'backordersMode', 'globalPedidos', 'currentUser'],
    codigo
  )(
    ...[w, fbDb, firebase, document, alert, () => true, consola],
    ...[rol, modo, [{ _fsId: 'p1', lines }], { email: 'x@example.com' }]
  );
  return { tocar: () => w._adjustAsigQty('SKU1', 'p1', 'CLIENTE', 1), servidor, directo, alert };
}

describe('unidades de backorder desde la computadora', () => {
  it.each(['vendedor', 'interno'])('%s: va por el servidor y no escribe directo', async (rol) => {
    const p = pantalla({ rol });
    await p.tocar();
    expect(p.servidor).toHaveBeenCalledWith({ pedidoId: 'p1', sku: 'SKU1', delta: 1 });
    expect(p.directo).not.toHaveBeenCalled();
    expect(p.alert).not.toHaveBeenCalled();
  });

  it.each(['admin', 'gerente'])('%s: sigue como antes', async (rol) => {
    const p = pantalla({ rol });
    await p.tocar();
    expect(p.directo).toHaveBeenCalledOnce();
    expect(p.servidor).not.toHaveBeenCalled();
  });

  it('interno: Stock Asignado y líneas que no están en backorder siguen como antes', async () => {
    for (const caso of [{ modo: 'asignacion', state: 'ASIG' }, { state: 'ASIG' }]) {
      const p = pantalla({ rol: 'interno', ...caso });
      await p.tocar();
      expect(p.directo).toHaveBeenCalledOnce();
      expect(p.servidor).not.toHaveBeenCalled();
    }
  });

  it('si el servidor lo rechaza, muestra su mensaje', async () => {
    const p = pantalla({ rol: 'vendedor', respuesta: { ok: false, message: 'No es tuyo.' } });
    await p.tocar();
    expect(p.alert).toHaveBeenCalledWith('No es tuyo.');
  });

  it('sin permiso en una escritura directa, lo explica en castellano', async () => {
    const falla = Object.assign(new Error('Missing or insufficient permissions.'), {
      code: 'permission-denied',
    });
    const p = pantalla({ rol: 'vendedor', modo: 'asignacion', state: 'ASIG', falla });
    await p.tocar();
    expect(p.alert.mock.calls[0][0]).toMatch(/No tenés permiso/);
  });
});
