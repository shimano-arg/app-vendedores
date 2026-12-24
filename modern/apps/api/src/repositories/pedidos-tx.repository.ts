import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14, PedidoLineaEstado, PedidoSource } from '@shimano/db';
import { splitPedidoLine, type SplitOutputLine } from '@shimano/shared';
import { createStockRepository, type StockRepository } from './stock.repository.js';
import { createBackorderRepository, type BackorderRepository } from './backorder.repository.js';
import type { SapOutboxRepository } from './sap-outbox.repository.js';

/**
 * Repositorio transaccional de Pedidos (R14 Bloque B).
 *
 * Diferente del `pedidos.repository.ts` de Bloque A (que sólo lee + filtra
 * por vendedor). Este repo:
 *   - Crea pedido con N líneas (pending).
 *   - Confirma pedido: split por disponibilidad + reserva stock + BO atómico.
 *   - Cancela pedido: libera reservas.
 *   - Consulta pedido + líneas + BO + ASIG.
 *
 * Invariantes I2, I5, I6, I7, I10 (ver R14_BLOQUE_B_INVARIANTES.md).
 */

export interface CreatePedidoInput {
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly lineas: ReadonlyArray<{
    readonly sku: string;
    readonly cantidad: number;
    readonly precioUnitario: number;
  }>;
  readonly notas?: string;
  readonly source?: PedidoSource;
  /** Idempotencia. Si viene y ya existe, devuelve el pedido existente. */
  readonly syncBatchId?: string;
}

export interface PedidoWithLines {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly state: string;
  readonly orderNumber: number | null;
  readonly syncBatchId: string | null;
  readonly source: PedidoSource;
  readonly confirmedAt: string | null;
  readonly createdAt: string;
  /** R24 P11.G — optimistic lock version. 0 al crear, +1 por cada transicion de state. */
  readonly commitVersion: number;
  readonly lineas: ReadonlyArray<{
    readonly id: string;
    readonly sku: string;
    readonly cantidad: number;
    readonly qtyOpen: number;
    readonly precioUnitario: number;
    readonly estado: PedidoLineaEstado;
    readonly parentLineId: string | null;
  }>;
}

export interface ConfirmOpts {
  readonly byVendorKey: string;
  readonly isAdmin: boolean;
  readonly deposito?: string; // default '11'
  /**
   * R24 P11.G — expected commit_version. Si viene, el UPDATE condicional
   * falla con CommitVersionConflictError si otro worker ya avanzo la
   * version. Si no viene, el repo lee la version actual y usa esa como
   * esperada (back-compat: una sola llamada funciona igual que antes,
   * pero dos llamadas concurrentes producen 1 success + 1 conflict).
   */
  readonly expectedVersion?: number;
}

export class PedidoNotFoundError extends Error {
  readonly code = 'pedido_not_found';
  constructor(public readonly id: string) {
    super(`pedido_not_found id=${id}`);
  }
}

export class PedidoAccessDeniedError extends Error {
  readonly code = 'pedido_access_denied';
  constructor(
    public readonly id: string,
    public readonly byVendorKey: string,
  ) {
    super(`pedido_access_denied id=${id} byVendorKey=${byVendorKey}`);
  }
}

export class PedidoInvalidStateError extends Error {
  readonly code = 'pedido_invalid_state';
  constructor(
    public readonly id: string,
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`pedido_invalid_state id=${id} from=${from} to=${to}`);
  }
}

/**
 * R24 P11.G — Optimistic lock conflict.
 *
 * Se lanza cuando un UPDATE condicionado por `commit_version=$expected`
 * devuelve RETURNING vacio (otro worker avanzo la version primero).
 * Equivalente al abort de runTransaction legacy cuando `_commitVersion`
 * cambia entre el read y el write.
 */
export class CommitVersionConflictError extends Error {
  readonly code = 'commit_version_conflict';
  constructor(
    public readonly id: string,
    public readonly expected: number,
    public readonly actual: number,
  ) {
    super(`commit_version_conflict id=${id} expected=${expected} actual=${actual}`);
  }
}

// Validación de transiciones de estado (máquina de estados cerrada).
const ALLOWED_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['pending', 'cancelled'],
  pending: ['confirmed', 'cancelled'],
  confirmed: ['invoiced', 'cancelled', 'backorder'],
  backorder: ['confirmed', 'cancelled'],
  invoiced: [],
  cancelled: [],
};

export interface PedidosTxRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
  readonly stockRepo?: StockRepository;
  readonly backorderRepo?: BackorderRepository;
  /**
   * R18 §9 — outbox SAP. Si se inyecta, confirm() crea un entry
   * `pedido_confirmed` en la MISMA transaccion (patron Transactional
   * Outbox). Si no se inyecta, confirm sigue funcionando (backwards compat).
   */
  readonly sapOutboxRepo?: SapOutboxRepository;
}

/** Fixtures en memoria para modo sin DB. */
interface FixturePedido {
  id: string;
  vendedorId: string;
  clienteId: string;
  state: string;
  orderNumber: number | null;
  syncBatchId: string | null;
  source: PedidoSource;
  confirmedAt: string | null;
  createdAt: string;
  /** R24 P11.G — optimistic lock. */
  commitVersion: number;
  lineas: Array<{
    id: string;
    sku: string;
    cantidad: number;
    qtyOpen: number;
    precioUnitario: number;
    estado: PedidoLineaEstado;
    parentLineId: string | null;
  }>;
  backorder: Array<{
    id: string;
    pedidoLineaId: string;
    sku: string;
    qtyPendiente: number;
    resolvedAt: string | null;
  }>;
}

export function createPedidosTxRepository(deps: PedidosTxRepoDeps = {}) {
  const { db } = deps;
  const stockRepo = deps.stockRepo ?? createStockRepository(db ? { db } : {});
  const backorderRepo = deps.backorderRepo ?? createBackorderRepository(db ? { db } : {});
  const sapOutboxRepo = deps.sapOutboxRepo ?? null;

  const fixturePedidos = new Map<string, FixturePedido>();
  let orderNumberCounter = 100000;

  async function create(input: CreatePedidoInput): Promise<PedidoWithLines> {
    // Idempotencia por syncBatchId.
    if (input.syncBatchId) {
      const existing = await findBySyncBatch(input.syncBatchId);
      if (existing) return existing;
    }

    if (!db) {
      const id = `pedido-${crypto.randomUUID()}`;
      const pedido: FixturePedido = {
        id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        state: 'pending',
        orderNumber: null,
        syncBatchId: input.syncBatchId ?? null,
        source: input.source ?? 'app',
        confirmedAt: null,
        createdAt: new Date().toISOString(),
        commitVersion: 0,
        lineas: input.lineas.map((l) => ({
          id: `linea-${crypto.randomUUID()}`,
          sku: l.sku,
          cantidad: l.cantidad,
          qtyOpen: l.cantidad,
          precioUnitario: l.precioUnitario,
          estado: 'pending' as PedidoLineaEstado,
          parentLineId: null,
        })),
        backorder: [],
      };
      fixturePedidos.set(id, pedido);
      return toPedidoWithLines(pedido);
    }

    return db.transaction().execute(async (trx) => {
      const pedidoRow = await trx
        .insertInto('pedidos')
        .values({
          vendedor_id: input.vendedorId,
          cliente_id: input.clienteId,
          state: 'pending',
          notas: input.notas ?? null,
          source: input.source ?? 'app',
          sync_batch_id: input.syncBatchId ?? null,
        })
        .returning(['id', 'created_at', 'source'])
        .executeTakeFirstOrThrow();

      const inserted = await trx
        .insertInto('pedido_lineas')
        .values(
          input.lineas.map((l) => ({
            pedido_id: pedidoRow.id,
            sku: l.sku,
            cantidad: l.cantidad,
            qty_open: l.cantidad,
            precio_unitario: l.precioUnitario,
            estado: 'pending' as PedidoLineaEstado,
          })),
        )
        .returning(['id', 'sku', 'cantidad', 'qty_open', 'precio_unitario', 'estado'])
        .execute();

      return {
        id: pedidoRow.id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        state: 'pending',
        orderNumber: null,
        syncBatchId: input.syncBatchId ?? null,
        source: pedidoRow.source,
        confirmedAt: null,
        createdAt: pedidoRow.created_at.toISOString(),
        commitVersion: 0,
        lineas: inserted.map((l) => ({
          id: l.id,
          sku: l.sku,
          cantidad: l.cantidad,
          qtyOpen: l.qty_open,
          precioUnitario: Number(l.precio_unitario),
          estado: l.estado,
          parentLineId: null,
        })),
      } as PedidoWithLines;
    });
  }

  async function findBySyncBatch(syncBatchId: string): Promise<PedidoWithLines | null> {
    if (!db) {
      for (const p of fixturePedidos.values()) {
        if (p.syncBatchId === syncBatchId) return toPedidoWithLines(p);
      }
      return null;
    }
    const row = await db
      .selectFrom('pedidos')
      .selectAll()
      .where('sync_batch_id', '=', syncBatchId)
      .executeTakeFirst();
    if (!row) return null;
    return getById(row.id);
  }

  async function getById(id: string): Promise<PedidoWithLines | null> {
    if (!db) {
      const p = fixturePedidos.get(id);
      return p ? toPedidoWithLines(p) : null;
    }
    const pedido = await db.selectFrom('pedidos').selectAll().where('id', '=', id).executeTakeFirst();
    if (!pedido) return null;
    const lineas = await db
      .selectFrom('pedido_lineas')
      .selectAll()
      .where('pedido_id', '=', id)
      .orderBy('created_at', 'asc')
      .execute();
    return {
      id: pedido.id,
      vendedorId: pedido.vendedor_id,
      clienteId: pedido.cliente_id,
      state: pedido.state,
      orderNumber: pedido.order_number,
      syncBatchId: pedido.sync_batch_id,
      source: pedido.source,
      confirmedAt: pedido.confirmed_at ? pedido.confirmed_at.toISOString() : null,
      createdAt: pedido.created_at.toISOString(),
      commitVersion: Number((pedido as { commit_version?: number }).commit_version ?? 0),
      lineas: lineas.map((l) => ({
        id: l.id,
        sku: l.sku,
        cantidad: l.cantidad,
        qtyOpen: l.qty_open,
        precioUnitario: Number(l.precio_unitario),
        estado: l.estado,
        parentLineId: l.parent_line_id,
      })),
    };
  }

  /**
   * Confirma un pedido (I2, I5, I6, I10).
   *
   * Pasos (atómicos):
   *   1. Lock SELECT FOR UPDATE del pedido.
   *   2. Validar permiso (admin o mismo vendorKey).
   *   3. Validar transición (pending → confirmed).
   *   4. Asignar order_number via sequence (idempotente si ya tiene).
   *   5. Por cada línea pending:
   *      - computar getDisp(sku).
   *      - aplicar splitPedidoLine.
   *      - si split → UPDATE original linea + INSERT línea hija BO.
   *      - reservar stock del tramo confirmed.
   *      - crear backorder_items para el tramo BO.
   *   6. UPDATE pedido.state='confirmed' + confirmed_at=NOW().
   *
   * Si cualquier paso falla → ROLLBACK total.
   */
  async function confirm(id: string, opts: ConfirmOpts): Promise<PedidoWithLines> {
    const deposito = opts.deposito ?? '11';

    if (!db) {
      const p = fixturePedidos.get(id);
      if (!p) throw new PedidoNotFoundError(id);
      if (!opts.isAdmin && p.vendedorId !== opts.byVendorKey) {
        throw new PedidoAccessDeniedError(id, opts.byVendorKey);
      }

      // R24 P11.G — optimistic lock check (fixture).
      //
      // Semantica: hacer el "compare-and-swap" ANTES de ceder la ejecucion
      // (await) a otro cualquier await. Si expectedVersion viene, debe
      // coincidir con p.commitVersion. Si no viene, usar p.commitVersion
      // actual. Luego, de forma atomica (sincrona en fixture), incrementar
      // y marcar un token de ownership para serializar.
      //
      // Dos Promise.all paralelos: el primero en entrar lee version=0,
      // incrementa a 1 y continua; el segundo en entrar (siguiente tick)
      // lee version=1 pero su expected quedo en 0 -> conflict.
      const expected = opts.expectedVersion ?? p.commitVersion;
      if (expected !== p.commitVersion) {
        // Si ya esta confirmed y el caller no envio expected, considerar
        // idempotente (mismo contrato legacy: "ya esta confirmed → return").
        // Pero si el caller envio expected y no matchea, es conflict puro.
        if (opts.expectedVersion === undefined && p.state === 'confirmed') {
          return toPedidoWithLines(p);
        }
        throw new CommitVersionConflictError(id, expected, p.commitVersion);
      }

      // Idempotente: si ya está confirmed y expected matchea la version
      // confirmed (p.ej. caller con expected=1 sobre un pedido ya confirmed),
      // devolver as-is sin reprocesar.
      if (p.state === 'confirmed') return toPedidoWithLines(p);

      if (!ALLOWED_TRANSITIONS[p.state]?.includes('confirmed')) {
        throw new PedidoInvalidStateError(id, p.state, 'confirmed');
      }

      // Compare-and-swap: incrementar version AHORA (sincrono, sin await en
      // medio) para que el segundo entrante vea commitVersion=1 y falle.
      p.commitVersion = expected + 1;

      // order_number idempotente.
      if (!p.orderNumber) {
        orderNumberCounter += 1;
        p.orderNumber = orderNumberCounter;
      }

      const newLineas: typeof p.lineas = [];
      const newBackorders: typeof p.backorder = [];
      for (const line of p.lineas) {
        if (line.estado !== 'pending') {
          newLineas.push(line);
          continue;
        }
        const disp = await stockRepo.getDisponible(line.sku, deposito);
        const splits = splitPedidoLine(
          { sku: line.sku, cantidad: line.cantidad, precioUnitario: line.precioUnitario },
          () => disp,
        );
        await applySplitFixture(line, splits, newLineas, newBackorders, stockRepo, deposito);
      }
      p.lineas = newLineas;
      p.backorder.push(...newBackorders);
      // Mirror a BackorderRepo (fixture bridge).
      for (const bo of newBackorders) {
        backorderRepo._fixtureAdd({
          id: bo.id,
          pedidoId: p.id,
          pedidoLineaId: bo.pedidoLineaId,
          sku: bo.sku,
          qtyPendiente: bo.qtyPendiente,
          qtyCumplida: 0,
          createdAt: new Date().toISOString(),
          resolvedAt: bo.resolvedAt,
        });
      }
      p.state = 'confirmed';
      p.confirmedAt = new Date().toISOString();
      // R18 §9 — Transactional Outbox entry (fixture path).
      if (sapOutboxRepo) {
        await sapOutboxRepo.enqueue({
          aggregateType: 'pedido',
          aggregateId: p.id,
          eventType: 'pedido_confirmed',
          idempotencyKey: `pedido:${p.id}:confirmed`,
          payload: {
            pedidoId: p.id,
            orderNumber: p.orderNumber,
            vendedorId: p.vendedorId,
            clienteId: p.clienteId,
            confirmedAt: p.confirmedAt,
            lineasCount: p.lineas.length,
          },
        });
      }
      return toPedidoWithLines(p);
    }

    return db.transaction().execute(async (trx) => {
      const pedido = await trx
        .selectFrom('pedidos')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!pedido) throw new PedidoNotFoundError(id);
      if (!opts.isAdmin && pedido.vendedor_id !== opts.byVendorKey) {
        throw new PedidoAccessDeniedError(id, opts.byVendorKey);
      }

      // R24 P11.G — optimistic lock check (DB).
      const currentVersion = Number(
        (pedido as { commit_version?: number }).commit_version ?? 0,
      );
      const expectedVersion = opts.expectedVersion ?? currentVersion;
      if (expectedVersion !== currentVersion) {
        if (opts.expectedVersion === undefined && pedido.state === 'confirmed') {
          const fresh = await getByIdWithTrx(trx, id);
          if (fresh) return fresh;
        }
        throw new CommitVersionConflictError(id, expectedVersion, currentVersion);
      }

      if (pedido.state === 'confirmed') {
        // Idempotente: salir antes de validar transición.
        const fresh = await getByIdWithTrx(trx, id);
        if (fresh) return fresh;
      } else if (!ALLOWED_TRANSITIONS[pedido.state]?.includes('confirmed')) {
        throw new PedidoInvalidStateError(id, pedido.state, 'confirmed');
      }

      // order_number via sequence (idempotente: UPDATE solo si NULL).
      let orderNumber = pedido.order_number;
      if (orderNumber === null) {
        const seqRow = await sql<{ nextval: string }>`SELECT nextval('pedidos_order_number_seq') AS nextval`
          .execute(trx);
        orderNumber = Number(seqRow.rows[0]?.nextval ?? 0);
        await trx
          .updateTable('pedidos')
          .set({ order_number: orderNumber })
          .where('id', '=', id)
          .where('order_number', 'is', null)
          .execute();
      }

      const lineas = await trx
        .selectFrom('pedido_lineas')
        .selectAll()
        .where('pedido_id', '=', id)
        .where('estado', '=', 'pending')
        .execute();

      for (const line of lineas) {
        const disp = await stockRepo.getDisponible(line.sku, deposito, trx);
        const splits = splitPedidoLine(
          {
            sku: line.sku,
            cantidad: line.cantidad,
            precioUnitario: Number(line.precio_unitario),
          },
          () => disp,
        );
        if (splits.length === 0) continue;

        // Caso 1: una sola línea resultante (confirmed total o BO total).
        if (splits.length === 1) {
          const only = splits[0]!;
          await trx
            .updateTable('pedido_lineas')
            .set({ estado: only.estado, qty_open: only.qtyOpen })
            .where('id', '=', line.id)
            .execute();
          if (only.estado === 'confirmed') {
            await stockRepo.reserve(line.sku, deposito, only.cantidad, trx);
          } else if (only.estado === 'backorder') {
            await trx
              .insertInto('backorder_items')
              .values({
                pedido_id: id,
                pedido_linea_id: line.id,
                sku: line.sku,
                qty_pendiente: only.cantidad,
              })
              .execute();
          }
          continue;
        }

        // Caso 2: split 2 líneas.
        const confirmed = splits.find((s) => s.estado === 'confirmed');
        const backorder = splits.find((s) => s.estado === 'backorder');
        if (!confirmed || !backorder) {
          throw new Error('invariant_broken: split produjo estados inesperados');
        }

        // La línea original pasa a confirmed con qty=disp.
        await trx
          .updateTable('pedido_lineas')
          .set({
            cantidad: confirmed.cantidad,
            qty_open: confirmed.qtyOpen,
            estado: 'confirmed',
          })
          .where('id', '=', line.id)
          .execute();
        await stockRepo.reserve(line.sku, deposito, confirmed.cantidad, trx);

        // Nueva línea hija BO con parent_line_id = original.
        const child = await trx
          .insertInto('pedido_lineas')
          .values({
            pedido_id: id,
            sku: line.sku,
            cantidad: backorder.cantidad,
            qty_open: backorder.qtyOpen,
            precio_unitario: backorder.precioUnitario,
            origen: 'app',
            estado: 'backorder',
            parent_line_id: line.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        await trx
          .insertInto('backorder_items')
          .values({
            pedido_id: id,
            pedido_linea_id: child.id,
            sku: line.sku,
            qty_pendiente: backorder.cantidad,
          })
          .execute();
      }

      const confirmedAt = new Date().toISOString();
      // R24 P11.G — UPDATE condicionado por commit_version (optimistic lock).
      // Si otro worker ya avanzo la version entre el SELECT y este UPDATE,
      // RETURNING vacio -> CommitVersionConflictError. Aunque FOR UPDATE ya
      // serializa, mantener el WHERE commit_version=$expected cumple el
      // contrato definido por el repo fixture y protege ante cambios de
      // isolation level (RR vs RC).
      const updated = await trx
        .updateTable('pedidos')
        .set({
          state: 'confirmed',
          confirmed_at: confirmedAt,
          commit_version: expectedVersion + 1,
        })
        .where('id', '=', id)
        .where('commit_version', '=', expectedVersion)
        .returning('id')
        .executeTakeFirst();
      if (!updated) {
        throw new CommitVersionConflictError(id, expectedVersion, currentVersion + 1);
      }

      // R18 §9 — Transactional Outbox: MISMA transaccion. Idempotente
      // por (aggregate_type, aggregate_id, event_type) UNIQUE.
      if (sapOutboxRepo) {
        // Cast: `sap_outbox` vive en `Database` base; `DatabaseR14` extiende
        // Database, pero Kysely no infiere la varianza entre interfaces
        // conflictivas (PedidoTable override). El cast es seguro porque
        // el runtime usa la misma conexion PG.
        await sapOutboxRepo.enqueue(
          {
            aggregateType: 'pedido',
            aggregateId: id,
            eventType: 'pedido_confirmed',
            idempotencyKey: `pedido:${id}:confirmed`,
            payload: {
              pedidoId: id,
              orderNumber,
              vendedorId: pedido.vendedor_id,
              clienteId: pedido.cliente_id,
              confirmedAt,
            },
          },
          trx as never,
        );
      }

      const fresh = await getByIdWithTrx(trx, id);
      if (!fresh) throw new Error('invariant_broken: pedido missing after confirm');
      return fresh;
    });
  }

  async function getByIdWithTrx(
    // biome-ignore lint/suspicious/noExplicitAny: Kysely trx typing
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trx: any,
    id: string,
  ): Promise<PedidoWithLines | null> {
    const pedido = await trx.selectFrom('pedidos').selectAll().where('id', '=', id).executeTakeFirst();
    if (!pedido) return null;
    const lineas = await trx
      .selectFrom('pedido_lineas')
      .selectAll()
      .where('pedido_id', '=', id)
      .orderBy('created_at', 'asc')
      .execute();
    return {
      id: pedido.id,
      vendedorId: pedido.vendedor_id,
      clienteId: pedido.cliente_id,
      state: pedido.state,
      orderNumber: pedido.order_number,
      syncBatchId: pedido.sync_batch_id,
      source: pedido.source,
      confirmedAt: pedido.confirmed_at ? pedido.confirmed_at.toISOString() : null,
      createdAt: pedido.created_at.toISOString(),
      commitVersion: Number((pedido as { commit_version?: number }).commit_version ?? 0),
      // biome-ignore lint/suspicious/noExplicitAny: Kysely row typing
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lineas: lineas.map((l: any) => ({
        id: l.id,
        sku: l.sku,
        cantidad: l.cantidad,
        qtyOpen: l.qty_open,
        precioUnitario: Number(l.precio_unitario),
        estado: l.estado,
        parentLineId: l.parent_line_id,
      })),
    };
  }

  async function cancel(id: string, opts: ConfirmOpts): Promise<PedidoWithLines> {
    const deposito = opts.deposito ?? '11';
    if (!db) {
      const p = fixturePedidos.get(id);
      if (!p) throw new PedidoNotFoundError(id);
      if (!opts.isAdmin && p.vendedorId !== opts.byVendorKey) {
        throw new PedidoAccessDeniedError(id, opts.byVendorKey);
      }
      if (!ALLOWED_TRANSITIONS[p.state]?.includes('cancelled')) {
        throw new PedidoInvalidStateError(id, p.state, 'cancelled');
      }
      // Liberar reservas de líneas confirmed.
      for (const l of p.lineas) {
        if (l.estado === 'confirmed') {
          await stockRepo.release(l.sku, deposito, l.qtyOpen);
        }
      }
      p.state = 'cancelled';
      p.lineas.forEach((l) => {
        if (l.estado === 'pending' || l.estado === 'confirmed' || l.estado === 'backorder') {
          l.estado = 'cancelled';
          l.qtyOpen = 0;
        }
      });
      p.backorder.forEach((b) => {
        if (!b.resolvedAt) b.resolvedAt = new Date().toISOString();
      });
      return toPedidoWithLines(p);
    }
    return db.transaction().execute(async (trx) => {
      const pedido = await trx
        .selectFrom('pedidos')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!pedido) throw new PedidoNotFoundError(id);
      if (!opts.isAdmin && pedido.vendedor_id !== opts.byVendorKey) {
        throw new PedidoAccessDeniedError(id, opts.byVendorKey);
      }
      if (!ALLOWED_TRANSITIONS[pedido.state]?.includes('cancelled')) {
        throw new PedidoInvalidStateError(id, pedido.state, 'cancelled');
      }
      const lineas = await trx
        .selectFrom('pedido_lineas')
        .selectAll()
        .where('pedido_id', '=', id)
        .where('estado', '=', 'confirmed')
        .execute();
      for (const l of lineas) {
        await stockRepo.release(l.sku, deposito, l.qty_open, trx);
      }
      await trx
        .updateTable('pedido_lineas')
        .set({ estado: 'cancelled', qty_cancelled: sql`qty_open`, qty_open: 0 })
        .where('pedido_id', '=', id)
        .where('estado', 'in', ['pending', 'confirmed', 'backorder'])
        .execute();
      await trx
        .updateTable('backorder_items')
        .set({ resolved_at: new Date().toISOString() })
        .where('pedido_id', '=', id)
        .where('resolved_at', 'is', null)
        .execute();
      await trx
        .updateTable('pedidos')
        .set({ state: 'cancelled' })
        .where('id', '=', id)
        .execute();
      const fresh = await getByIdWithTrx(trx, id);
      if (!fresh) throw new Error('invariant_broken: pedido missing after cancel');
      return fresh;
    });
  }

  /**
   * Lista pedidos filtrados por vendedor (double-check defense-in-depth).
   * Admin puede pasar byVendorKey=null para ver todos.
   */
  async function listByVendor(
    byVendorKey: string | null,
    isAdmin: boolean,
  ): Promise<readonly PedidoWithLines[]> {
    if (byVendorKey === null && !isAdmin) return [];
    if (!db) {
      const arr = Array.from(fixturePedidos.values()).filter(
        (p) => isAdmin || p.vendedorId === byVendorKey,
      );
      return arr.map(toPedidoWithLines);
    }
    let query = db.selectFrom('pedidos').select(['id']).orderBy('created_at', 'desc').limit(200);
    if (byVendorKey !== null) query = query.where('vendedor_id', '=', byVendorKey);
    const rows = await query.execute();
    const result: PedidoWithLines[] = [];
    for (const r of rows) {
      const p = await getById(r.id);
      if (p) result.push(p);
    }
    return result;
  }

  /**
   * R18 §10.1 — Lista pedidos en state='pending' con created_at
   * anterior a now() - minutes. Preserva la frecuencia legacy
   * (functions/auto-confirm-pedidos.js corre cada 2 min; umbral=10 min).
   */
  async function listPendingOlderThan(
    minutes: number,
    limit = 100,
  ): Promise<readonly PedidoWithLines[]> {
    if (!Number.isFinite(minutes) || minutes <= 0) return [];
    const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
    if (!db) {
      const arr = Array.from(fixturePedidos.values())
        .filter((p) => p.state === 'pending' && p.createdAt < cutoff)
        .slice(0, limit);
      return arr.map(toPedidoWithLines);
    }
    const rows = await db
      .selectFrom('pedidos')
      .select(['id'])
      .where('state', '=', 'pending')
      .where('created_at', '<', sql<Date>`${cutoff}::timestamptz`)
      .orderBy('created_at', 'asc')
      .limit(limit)
      .execute();
    const out: PedidoWithLines[] = [];
    for (const r of rows) {
      const p = await getById(r.id);
      if (p) out.push(p);
    }
    return out;
  }

  /**
   * R18 §10.1 — Promueve pedidos pending > `olderMinutes` a confirmed.
   * Idempotente: pedidos ya confirmed se saltan. Respeta sync_batch_id
   * para no duplicar si otro worker corrio en paralelo.
   *
   * Preserva contrato legacy:
   *   - frecuencia: cron cada 2 min (config afuera, ver cron-config.yaml).
   *   - umbral: 10 min (parametrizable).
   *   - kill switch: la capa route-layer debe chequear flag antes de llamar.
   *
   * Idempotencia per-run:
   *   - Si `syncBatchId` llega, todos los pedidos procesados en este run
   *     comparten el mismo batch id en un log fuera-de-scope. El confirm
   *     en si mismo es idempotente por pedido.
   */
  async function autoConfirmPending(opts: {
    olderMinutes?: number;
    limit?: number;
    syncBatchId?: string;
  }): Promise<{
    processed: number;
    confirmed: number;
    skipped: number;
    errors: Array<{ id: string; code: string }>;
  }> {
    const olderMinutes = opts.olderMinutes ?? 10;
    const limit = opts.limit ?? 100;
    const candidates = await listPendingOlderThan(olderMinutes, limit);
    const errors: Array<{ id: string; code: string }> = [];
    let confirmed = 0;
    let skipped = 0;
    for (const p of candidates) {
      try {
        const next = await confirm(p.id, { byVendorKey: p.vendedorId, isAdmin: true });
        if (next.state === 'confirmed') confirmed += 1;
        else skipped += 1;
      } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? 'unknown_error';
        errors.push({ id: p.id, code });
      }
    }
    return {
      processed: candidates.length,
      confirmed,
      skipped,
      errors,
    };
  }

  // ================================================================
  // R18 §11 — line-level edit (addLine / updateLine / deleteLine).
  //
  // Reglas:
  //   - Solo state in {draft, pending}. Confirmed+ no editable.
  //   - byVendorKey debe ser del pedido (o admin).
  //   - cantidad > 0. qtyOpen inicial = cantidad (pre-confirm).
  //   - sku min 3 chars (consistente con PedidoCreateSchema).
  //
  // Fixture-mode implementado. DB-mode usa Kysely transaction.
  // ================================================================

  const EDITABLE_STATES = new Set(['draft', 'pending']);

  function assertEditable(p: { state: string }, id: string): void {
    if (!EDITABLE_STATES.has(p.state)) {
      throw new PedidoInvalidStateError(id, p.state, 'edit');
    }
  }

  function assertAccess(
    p: { vendedorId: string },
    id: string,
    byVendorKey: string,
    isAdmin: boolean,
  ): void {
    if (isAdmin) return;
    if (p.vendedorId !== byVendorKey) {
      throw new PedidoAccessDeniedError(id, byVendorKey);
    }
  }

  async function addLine(
    pedidoId: string,
    line: { readonly sku: string; readonly cantidad: number; readonly precioUnitario: number },
    opts: { readonly byVendorKey: string; readonly isAdmin: boolean },
  ): Promise<PedidoWithLines> {
    if (!db) {
      const p = fixturePedidos.get(pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      const newLine = {
        id: `line-${crypto.randomUUID()}`,
        sku: line.sku,
        cantidad: line.cantidad,
        qtyOpen: line.cantidad,
        precioUnitario: line.precioUnitario,
        estado: 'pending' as PedidoLineaEstado,
        parentLineId: null,
      };
      p.lineas.push(newLine);
      return toPedidoWithLines(p);
    }
    return db.transaction().execute(async (trx) => {
      const p = await getByIdWithTrx(trx, pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      await trx
        .insertInto('pedido_lineas')
        .values({
          id: `line-${crypto.randomUUID()}`,
          pedido_id: pedidoId,
          sku: line.sku,
          cantidad: line.cantidad,
          qty_open: line.cantidad,
          precio_unitario: line.precioUnitario,
          estado: 'pending',
          parent_line_id: null,
        } as never)
        .execute();
      const updated = await getById(pedidoId);
      if (!updated) throw new PedidoNotFoundError(pedidoId);
      return updated;
    });
  }

  async function updateLine(
    pedidoId: string,
    lineId: string,
    patch: { readonly cantidad?: number; readonly precioUnitario?: number },
    opts: { readonly byVendorKey: string; readonly isAdmin: boolean },
  ): Promise<PedidoWithLines> {
    if (!db) {
      const p = fixturePedidos.get(pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      const line = p.lineas.find((l) => l.id === lineId);
      if (!line) throw new PedidoNotFoundError(`${pedidoId}#${lineId}`);
      if (patch.cantidad !== undefined) {
        line.cantidad = patch.cantidad;
        line.qtyOpen = patch.cantidad;
      }
      if (patch.precioUnitario !== undefined) {
        line.precioUnitario = patch.precioUnitario;
      }
      return toPedidoWithLines(p);
    }
    return db.transaction().execute(async (trx) => {
      const p = await getByIdWithTrx(trx, pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      const updateSet: Record<string, number> = {};
      if (patch.cantidad !== undefined) {
        updateSet.cantidad = patch.cantidad;
        updateSet.qty_open = patch.cantidad;
      }
      if (patch.precioUnitario !== undefined) {
        updateSet.precio_unitario = patch.precioUnitario;
      }
      if (Object.keys(updateSet).length > 0) {
        await trx
          .updateTable('pedido_lineas')
          .set(updateSet as never)
          .where('id', '=', lineId)
          .where('pedido_id', '=', pedidoId)
          .execute();
      }
      const updated = await getById(pedidoId);
      if (!updated) throw new PedidoNotFoundError(pedidoId);
      return updated;
    });
  }

  async function deleteLine(
    pedidoId: string,
    lineId: string,
    opts: { readonly byVendorKey: string; readonly isAdmin: boolean },
  ): Promise<PedidoWithLines> {
    if (!db) {
      const p = fixturePedidos.get(pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      const idx = p.lineas.findIndex((l) => l.id === lineId);
      if (idx < 0) throw new PedidoNotFoundError(`${pedidoId}#${lineId}`);
      p.lineas.splice(idx, 1);
      return toPedidoWithLines(p);
    }
    return db.transaction().execute(async (trx) => {
      const p = await getByIdWithTrx(trx, pedidoId);
      if (!p) throw new PedidoNotFoundError(pedidoId);
      assertAccess(p, pedidoId, opts.byVendorKey, opts.isAdmin);
      assertEditable(p, pedidoId);
      await trx
        .deleteFrom('pedido_lineas')
        .where('id', '=', lineId)
        .where('pedido_id', '=', pedidoId)
        .execute();
      const updated = await getById(pedidoId);
      if (!updated) throw new PedidoNotFoundError(pedidoId);
      return updated;
    });
  }

  return {
    create,
    getById,
    findBySyncBatch,
    confirm,
    cancel,
    listByVendor,
    listPendingOlderThan,
    autoConfirmPending,
    addLine,
    updateLine,
    deleteLine,
    /** Reset para tests (solo fixture). */
    _fixtureReset(): void {
      fixturePedidos.clear();
      orderNumberCounter = 100000;
    },
    /**
     * Fixture-only helper para tests: backdatea createdAt del pedido.
     * No-op en DB-mode.
     */
    _fixtureBackdate(id: string, minutesAgo: number): void {
      const p = fixturePedidos.get(id);
      if (!p) return;
      p.createdAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    },
  };
}

export type PedidosTxRepository = ReturnType<typeof createPedidosTxRepository>;

// ================================================================
// Helpers de fixture (modo sin DB)
// ================================================================

function toPedidoWithLines(p: {
  id: string;
  vendedorId: string;
  clienteId: string;
  state: string;
  orderNumber: number | null;
  syncBatchId: string | null;
  source: PedidoSource;
  confirmedAt: string | null;
  createdAt: string;
  commitVersion?: number;
  lineas: Array<{
    id: string;
    sku: string;
    cantidad: number;
    qtyOpen: number;
    precioUnitario: number;
    estado: PedidoLineaEstado;
    parentLineId: string | null;
  }>;
}): PedidoWithLines {
  return {
    id: p.id,
    vendedorId: p.vendedorId,
    clienteId: p.clienteId,
    state: p.state,
    orderNumber: p.orderNumber,
    syncBatchId: p.syncBatchId,
    source: p.source,
    confirmedAt: p.confirmedAt,
    createdAt: p.createdAt,
    commitVersion: p.commitVersion ?? 0,
    lineas: p.lineas.map((l) => ({ ...l })),
  };
}

async function applySplitFixture(
  original: {
    id: string;
    sku: string;
    cantidad: number;
    qtyOpen: number;
    precioUnitario: number;
    estado: PedidoLineaEstado;
    parentLineId: string | null;
  },
  splits: readonly SplitOutputLine[],
  newLineas: Array<{
    id: string;
    sku: string;
    cantidad: number;
    qtyOpen: number;
    precioUnitario: number;
    estado: PedidoLineaEstado;
    parentLineId: string | null;
  }>,
  newBackorders: Array<{
    id: string;
    pedidoLineaId: string;
    sku: string;
    qtyPendiente: number;
    resolvedAt: string | null;
  }>,
  stockRepo: StockRepository,
  deposito: string,
): Promise<void> {
  if (splits.length === 0) return;

  if (splits.length === 1) {
    const only = splits[0]!;
    const updated = {
      ...original,
      cantidad: only.cantidad,
      qtyOpen: only.qtyOpen,
      estado: only.estado,
    };
    newLineas.push(updated);
    if (only.estado === 'confirmed') {
      await stockRepo.reserve(only.sku, deposito, only.cantidad);
    } else if (only.estado === 'backorder') {
      newBackorders.push({
        id: `bo-${crypto.randomUUID()}`,
        pedidoLineaId: updated.id,
        sku: only.sku,
        qtyPendiente: only.cantidad,
        resolvedAt: null,
      });
    }
    return;
  }

  const confirmed = splits.find((s) => s.estado === 'confirmed')!;
  const backorder = splits.find((s) => s.estado === 'backorder')!;

  const confirmedLine = {
    ...original,
    cantidad: confirmed.cantidad,
    qtyOpen: confirmed.qtyOpen,
    estado: 'confirmed' as PedidoLineaEstado,
  };
  newLineas.push(confirmedLine);
  await stockRepo.reserve(confirmed.sku, deposito, confirmed.cantidad);

  const childId = `linea-${crypto.randomUUID()}`;
  const boLine = {
    id: childId,
    sku: backorder.sku,
    cantidad: backorder.cantidad,
    qtyOpen: backorder.qtyOpen,
    precioUnitario: backorder.precioUnitario,
    estado: 'backorder' as PedidoLineaEstado,
    parentLineId: original.id,
  };
  newLineas.push(boLine);
  newBackorders.push({
    id: `bo-${crypto.randomUUID()}`,
    pedidoLineaId: childId,
    sku: backorder.sku,
    qtyPendiente: backorder.cantidad,
    resolvedAt: null,
  });
}
