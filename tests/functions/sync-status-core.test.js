import { describe, expect, it, vi } from 'vitest';
import { limpiarTexto, registrarCorrida } from '../../functions/core/sync-status-core.js';

function armar() {
  const set = vi.fn(async () => {});
  let t = Date.parse('2026-01-05T12:00:00Z');
  return { set, deps: { db: { doc: () => ({ set }) }, nombre: 'stock', now: () => (t += 500) } };
}

describe('registrarCorrida', () => {
  it('anota una corrida buena sin tocar las demás', async () => {
    const a = armar();
    await registrarCorrida(a.deps, async () => ({ errores: 0, detalle: '3 artículos' }));
    const [doc, opts] = a.set.mock.calls[0];
    expect(opts).toEqual({ merge: true });
    expect(doc.syncs.stock).toMatchObject({ ok: true, duracionMs: 500, detalle: '3 artículos' });
    expect(doc.syncs.stock.ultimaOk).toBe(doc.syncs.stock.ultimaCorrida);
  });

  it('si falla, conserva la última buena y propaga el error', async () => {
    const a = armar();
    const falla = registrarCorrida(a.deps, async () => {
      throw new Error('SAP caído');
    });
    await expect(falla).rejects.toThrow('SAP caído');
    const e = a.set.mock.calls[0][0].syncs.stock;
    expect(e).toMatchObject({ ok: false, error: 'SAP caído' });
    expect(e).not.toHaveProperty('ultimaOk');
  });

  it('si no puede anotar, la sincronización no se entera', async () => {
    const a = armar();
    a.set.mockRejectedValue(new Error('firestore'));
    const r = registrarCorrida({ ...a.deps, log: () => {} }, async () => ({ detalle: 'x' }));
    await expect(r).resolves.toEqual({ detalle: 'x' });
  });

  it('saca correos, números largos y direcciones de los textos', () => {
    const t = limpiarTexto('falló a@b.test en https://sap.test:50000/b1s C20111111112');
    expect(t).toBe('falló [correo] en [url] C[número]');
  });
});
