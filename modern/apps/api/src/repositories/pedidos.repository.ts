import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';

/**
 * Repositorio de Pedidos con guard de vendedor server-side.
 *
 * Patron doble-check:
 *   - El middleware requireAuth + assertVendorScope ya valido en la capa HTTP.
 *   - El repo valida de nuevo al nivel de query (WHERE vendedor_id = $1)
 *     para que un bug en el router no exponga pedidos de otro vendedor.
 *
 * Esto implementa la restriccion "aislamiento por vendedor" del R10 Section 9
 * en profundidad: incluso con bypass de middleware, la query NUNCA devuelve
 * filas de otro vendedor_id.
 */

export interface PedidoResumen {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly state: string;
  readonly docNum: number | null;
}

export interface PedidosRepoDeps {
  readonly db?: Kysely<Database>;
}

/**
 * Fixtures sinteticos para modo sin DB.
 * Mismo shape que la tabla pedidos.
 */
const FIXTURE_PEDIDOS: readonly PedidoResumen[] = [
  {
    id: 'pedido-fx-001',
    vendedorId: 'vendedor-1',
    clienteId: 'cliente-a',
    state: 'pending',
    docNum: null,
  },
  {
    id: 'pedido-fx-002',
    vendedorId: 'vendedor-1',
    clienteId: 'cliente-c',
    state: 'confirmed',
    docNum: 12345,
  },
  {
    id: 'pedido-fx-003',
    vendedorId: 'vendedor-2',
    clienteId: 'cliente-b',
    state: 'invoiced',
    docNum: 12346,
  },
];

export function createPedidosRepository(deps: PedidosRepoDeps = {}) {
  const { db } = deps;

  return {
    /**
     * Lista pedidos de UN vendedor. Query parametrizada.
     * Rechazo implicito: si vendedorKey no coincide con ningun pedido -> [].
     */
    async getPedidosByVendedor(vendedorKey: string): Promise<readonly PedidoResumen[]> {
      if (!vendedorKey || typeof vendedorKey !== 'string') {
        // Rechazo por defecto: vendorKey vacio -> sin resultados.
        return [];
      }

      if (!db) {
        return FIXTURE_PEDIDOS.filter((p) => p.vendedorId === vendedorKey);
      }

      const rows = await db
        .selectFrom('pedidos')
        .select(['id', 'vendedor_id', 'cliente_id', 'state', 'doc_num'])
        .where('vendedor_id', '=', vendedorKey)
        .orderBy('updated_at', 'desc')
        .limit(200)
        .execute();

      return rows.map((r) => ({
        id: r.id,
        vendedorId: r.vendedor_id,
        clienteId: r.cliente_id,
        state: r.state as string,
        docNum: r.doc_num,
      }));
    },

    /**
     * Solo admin: lista todos los pedidos. Guarda interna extra:
     *   - El handler debe validar role=admin ANTES de llamar aqui.
     *   - El repo acepta pero loggea si alguien lo invoca sin flag isAdmin.
     */
    async getAllPedidos(opts: { readonly isAdmin: boolean }): Promise<readonly PedidoResumen[]> {
      if (!opts.isAdmin) {
        return [];
      }
      if (!db) {
        return FIXTURE_PEDIDOS;
      }
      const rows = await db
        .selectFrom('pedidos')
        .select(['id', 'vendedor_id', 'cliente_id', 'state', 'doc_num'])
        .orderBy('updated_at', 'desc')
        .limit(500)
        .execute();
      return rows.map((r) => ({
        id: r.id,
        vendedorId: r.vendedor_id,
        clienteId: r.cliente_id,
        state: r.state as string,
        docNum: r.doc_num,
      }));
    },
  };
}

export type PedidosRepository = ReturnType<typeof createPedidosRepository>;
