import { describe, it, expect } from 'vitest';
import { createPedidosRepository } from '../src/repositories/pedidos.repository';

/**
 * Doble-check: el repo filtra por vendedor incluso si el middleware falla.
 * Esta es la capa de defense-in-depth del R10 Section 9.
 */

const repo = createPedidosRepository();

describe('pedidos.repository (fixture mode)', () => {
  it('getPedidosByVendedor solo devuelve pedidos del vendedor pedido', async () => {
    const res1 = await repo.getPedidosByVendedor('vendedor-1');
    const res2 = await repo.getPedidosByVendedor('vendedor-2');
    expect(res1.length).toBeGreaterThan(0);
    expect(res2.length).toBeGreaterThan(0);
    for (const p of res1) {
      expect(p.vendedorId).toBe('vendedor-1');
    }
    for (const p of res2) {
      expect(p.vendedorId).toBe('vendedor-2');
    }
  });

  it('getPedidosByVendedor con key vacio devuelve []', async () => {
    const res = await repo.getPedidosByVendedor('');
    expect(res).toEqual([]);
  });

  it('getAllPedidos respeta flag isAdmin (rechazo por defecto)', async () => {
    const asAdmin = await repo.getAllPedidos({ isAdmin: true });
    const asNoAdmin = await repo.getAllPedidos({ isAdmin: false });
    expect(asAdmin.length).toBeGreaterThan(0);
    expect(asNoAdmin).toEqual([]);
  });
});
