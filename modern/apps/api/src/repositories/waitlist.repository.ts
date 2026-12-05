import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';

/**
 * Waitlist (R14 Bloque B).
 *
 * I3: la Waitlist NO reserva stock. Es pre-carga del vendedor; al materializar
 * dispara la creación de un pedido (que pasa por el flujo normal confirm).
 */

export interface WaitlistItemInput {
  readonly sku: string;
  readonly cantidad: number;
  readonly precioUnitario: number;
}

export interface WaitlistCreateInput {
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly items: ReadonlyArray<WaitlistItemInput>;
  readonly notas?: string;
  // R24 P11.D — campos opcionales para TTL con trazabilidad.
  readonly source?: string | null;
  readonly expiresAt?: string | null;
  readonly sourceAsigId?: string | null;
}

export type WaitlistState = 'open' | 'expired' | 'cancelled' | 'fulfilled';

export interface WaitlistRecord {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly notas: string | null;
  readonly createdAt: string;
  readonly materializedPedidoId: string | null;
  readonly materializedAt: string | null;
  // R24 P11.D
  readonly state: WaitlistState;
  readonly expiredAt: string | null;
  readonly source: string | null;
  readonly expiresAt: string | null;
  readonly sourceAsigId: string | null;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly sku: string;
    readonly cantidad: number;
    readonly precioUnitario: number;
  }>;
}

export interface WaitlistExpireResult {
  readonly expired: boolean;
  readonly asigReleased: boolean;
}

export class WaitlistNotFoundError extends Error {
  readonly code = 'waitlist_not_found';
  constructor(waitlistId: string) {
    super(`waitlist_not_found id=${waitlistId}`);
  }
}

export class WaitlistAccessDeniedError extends Error {
  readonly code = 'waitlist_access_denied';
  constructor(waitlistId: string) {
    super(`waitlist_access_denied id=${waitlistId}`);
  }
}

export class WaitlistAlreadyMaterializedError extends Error {
  readonly code = 'waitlist_already_materialized';
  constructor(waitlistId: string) {
    super(`waitlist_already_materialized id=${waitlistId}`);
  }
}

export interface WaitlistRepoDeps {
  readonly db?: Kysely<DatabaseR14>;
}

interface FixtureWaitlist {
  id: string;
  vendedorId: string;
  clienteId: string;
  notas: string | null;
  createdAt: string;
  materializedPedidoId: string | null;
  materializedAt: string | null;
  state: WaitlistState;
  expiredAt: string | null;
  source: string | null;
  expiresAt: string | null;
  sourceAsigId: string | null;
  items: Array<{ id: string; sku: string; cantidad: number; precioUnitario: number }>;
}

// R24 P11.D — TTL por source. Legacy actual solo tiene 7d para
// `stock-asignado-batch`; otras WL no tenian TTL automatico. Mantenemos
// ese contrato por default; otras sources sin TTL explicito NO expiran.
const WAITLIST_TTL_BY_SOURCE: Readonly<Record<string, number>> = Object.freeze({
  'stock-asignado-batch': 7,
});
export { WAITLIST_TTL_BY_SOURCE };

export function createWaitlistRepository(deps: WaitlistRepoDeps = {}) {
  const { db } = deps;
  const fixture = new Map<string, FixtureWaitlist>();

  function _computeExpiresAt(createdIso: string, source: string | null): string | null {
    if (!source) return null;
    const ttlDays = WAITLIST_TTL_BY_SOURCE[source];
    if (!ttlDays || !Number.isFinite(ttlDays) || ttlDays <= 0) return null;
    const createdMs = Date.parse(createdIso);
    if (!Number.isFinite(createdMs)) return null;
    return new Date(createdMs + ttlDays * 86_400_000).toISOString();
  }

  async function create(input: WaitlistCreateInput): Promise<WaitlistRecord> {
    const source = input.source ?? null;
    if (!db) {
      const id = `waitlist-${crypto.randomUUID()}`;
      const createdAt = new Date().toISOString();
      const expiresAt = input.expiresAt ?? _computeExpiresAt(createdAt, source);
      const rec: FixtureWaitlist = {
        id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        notas: input.notas ?? null,
        createdAt,
        materializedPedidoId: null,
        materializedAt: null,
        state: 'open',
        expiredAt: null,
        source,
        expiresAt,
        sourceAsigId: input.sourceAsigId ?? null,
        items: input.items.map((it) => ({
          id: `witem-${crypto.randomUUID()}`,
          sku: it.sku,
          cantidad: it.cantidad,
          precioUnitario: it.precioUnitario,
        })),
      };
      fixture.set(id, rec);
      return cloneRec(rec);
    }

    return db.transaction().execute(async (trx) => {
      const nowIso = new Date().toISOString();
      const expiresIso = input.expiresAt ?? _computeExpiresAt(nowIso, source);
      const header = await trx
        .insertInto('waitlists')
        .values({
          vendedor_id: input.vendedorId,
          cliente_id: input.clienteId,
          notas: input.notas ?? null,
          source,
          expires_at: expiresIso,
          source_asig_id: input.sourceAsigId ?? null,
        })
        .returning(['id', 'created_at'])
        .executeTakeFirstOrThrow();
      const items = await trx
        .insertInto('waitlist_items')
        .values(
          input.items.map((it) => ({
            waitlist_id: header.id,
            sku: it.sku,
            cantidad: it.cantidad,
            precio_unitario: it.precioUnitario,
          })),
        )
        .returning(['id', 'sku', 'cantidad', 'precio_unitario'])
        .execute();
      return {
        id: header.id,
        vendedorId: input.vendedorId,
        clienteId: input.clienteId,
        notas: input.notas ?? null,
        createdAt: header.created_at.toISOString(),
        materializedPedidoId: null,
        materializedAt: null,
        state: 'open',
        expiredAt: null,
        source,
        expiresAt: expiresIso,
        sourceAsigId: input.sourceAsigId ?? null,
        items: items.map((i) => ({
          id: i.id,
          sku: i.sku,
          cantidad: i.cantidad,
          precioUnitario: Number(i.precio_unitario),
        })),
      };
    });
  }

  async function getById(id: string): Promise<WaitlistRecord | null> {
    if (!db) {
      const rec = fixture.get(id);
      return rec ? cloneRec(rec) : null;
    }
    const header = await db.selectFrom('waitlists').selectAll().where('id', '=', id).executeTakeFirst();
    if (!header) return null;
    const items = await db
      .selectFrom('waitlist_items')
      .selectAll()
      .where('waitlist_id', '=', id)
      .orderBy('created_at', 'asc')
      .execute();
    return {
      id: header.id,
      vendedorId: header.vendedor_id,
      clienteId: header.cliente_id,
      notas: header.notas,
      createdAt: header.created_at.toISOString(),
      materializedPedidoId: header.materialized_pedido_id,
      materializedAt: header.materialized_at ? header.materialized_at.toISOString() : null,
      state: header.state,
      expiredAt: header.expired_at ? header.expired_at.toISOString() : null,
      source: header.source,
      expiresAt: header.expires_at ? header.expires_at.toISOString() : null,
      sourceAsigId: header.source_asig_id,
      items: items.map((i) => ({
        id: i.id,
        sku: i.sku,
        cantidad: i.cantidad,
        precioUnitario: Number(i.precio_unitario),
      })),
    };
  }

  /**
   * R24 P11.D — por default solo devuelve waitlists activas (state != expired/
   * cancelled/fulfilled). includeExpired=true habilita historico para
   * auditoria.
   */
  async function listByVendor(
    byVendorKey: string | null,
    isAdmin: boolean,
    opts: { includeExpired?: boolean } = {},
  ): Promise<readonly WaitlistRecord[]> {
    if (byVendorKey === null && !isAdmin) return [];
    const includeExpired = opts.includeExpired === true;
    if (!db) {
      const arr = Array.from(fixture.values()).filter(
        (w) =>
          (isAdmin || w.vendedorId === byVendorKey) &&
          (includeExpired || w.state === 'open'),
      );
      return arr.map(cloneRec);
    }
    let q = db.selectFrom('waitlists').select(['id']).orderBy('created_at', 'desc').limit(100);
    if (byVendorKey !== null) q = q.where('vendedor_id', '=', byVendorKey);
    if (!includeExpired) q = q.where('state', '=', 'open');
    const headers = await q.execute();
    const out: WaitlistRecord[] = [];
    for (const h of headers) {
      const r = await getById(h.id);
      if (r) out.push(r);
    }
    return out;
  }

  /**
   * Marca como materializada. NO crea el pedido — eso lo hace pedidos-tx.
   * Esta función se llama DENTRO de la misma transacción de create pedido,
   * o después idempotente.
   */
  async function markMaterialized(
    waitlistId: string,
    pedidoId: string,
    opts: { byVendorKey: string | null; isAdmin: boolean },
  ): Promise<void> {
    if (!db) {
      const rec = fixture.get(waitlistId);
      if (!rec) throw new WaitlistNotFoundError(waitlistId);
      if (!opts.isAdmin && rec.vendedorId !== opts.byVendorKey) {
        throw new WaitlistAccessDeniedError(waitlistId);
      }
      if (rec.materializedPedidoId && rec.materializedPedidoId !== pedidoId) {
        throw new WaitlistAlreadyMaterializedError(waitlistId);
      }
      rec.materializedPedidoId = pedidoId;
      rec.materializedAt = new Date().toISOString();
      // R24 P11.D: materializar = fulfilled (si estaba open).
      if (rec.state === 'open') rec.state = 'fulfilled';
      return;
    }
    await db.transaction().execute(async (trx) => {
      const rec = await trx
        .selectFrom('waitlists')
        .selectAll()
        .where('id', '=', waitlistId)
        .forUpdate()
        .executeTakeFirst();
      if (!rec) throw new WaitlistNotFoundError(waitlistId);
      if (!opts.isAdmin && rec.vendedor_id !== opts.byVendorKey) {
        throw new WaitlistAccessDeniedError(waitlistId);
      }
      if (rec.materialized_pedido_id && rec.materialized_pedido_id !== pedidoId) {
        throw new WaitlistAlreadyMaterializedError(waitlistId);
      }
      await trx
        .updateTable('waitlists')
        .set({
          materialized_pedido_id: pedidoId,
          materialized_at: new Date().toISOString(),
          // R24 P11.D: materializar = fulfilled.
          state: rec.state === 'open' ? 'fulfilled' : rec.state,
        })
        .where('id', '=', waitlistId)
        .execute();
    });
  }

  /**
   * R18 §10.2 + R24 P11.D — waitlists candidatas a expirar.
   *
   * Regla:
   *   - state='open' (solo activas).
   *   - expires_at < now (si NULL, fallback a created_at + ttlFallbackDays).
   *   - Si nowIso se provee, se usa como reloj (tests determinísticos).
   *
   * CRITICO: NO borra. El caller decide marcar expired via expireWaitlist.
   */
  async function listStaleWaitlists(opts: {
    olderDays?: number;
    nowIso?: string;
    limit?: number;
  }): Promise<readonly WaitlistRecord[]> {
    const limit = opts.limit ?? 100;
    const nowMs = opts.nowIso ? Date.parse(opts.nowIso) : Date.now();
    if (!Number.isFinite(nowMs)) return [];
    const fallbackDays = opts.olderDays;
    const nowIso = new Date(nowMs).toISOString();
    const hasFallback = typeof fallbackDays === 'number' && Number.isFinite(fallbackDays) && fallbackDays > 0;

    if (!db) {
      const arr: FixtureWaitlist[] = [];
      for (const w of fixture.values()) {
        if (w.state !== 'open') continue;
        let expMs: number | null = null;
        if (w.expiresAt) {
          const t = Date.parse(w.expiresAt);
          if (Number.isFinite(t)) expMs = t;
        }
        if (expMs === null && hasFallback) {
          const cMs = Date.parse(w.createdAt);
          if (Number.isFinite(cMs)) expMs = cMs + (fallbackDays as number) * 86_400_000;
        }
        if (expMs === null) continue; // sin expiry declarado y sin fallback -> no expira
        if (expMs > nowMs) continue;
        arr.push(w);
        if (arr.length >= limit) break;
      }
      return arr.map(cloneRec);
    }

    let q = db
      .selectFrom('waitlists')
      .select(['id'])
      .where('state', '=', 'open')
      .limit(limit)
      .orderBy('created_at', 'asc');
    if (hasFallback) {
      // Dos caminos: (a) expires_at NOT NULL AND expires_at < now,
      // (b) expires_at IS NULL AND created_at < now - fallback.
      const fallbackCutoff = new Date(nowMs - (fallbackDays as number) * 86_400_000).toISOString();
      q = q.where((eb) =>
        eb.or([
          eb('expires_at', '<', sql<Date>`${nowIso}::timestamptz`),
          eb.and([
            eb('expires_at', 'is', null),
            eb('created_at', '<', sql<Date>`${fallbackCutoff}::timestamptz`),
          ]),
        ]),
      );
    } else {
      q = q.where('expires_at', '<', sql<Date>`${nowIso}::timestamptz`);
    }
    const rows = await q.execute();
    const out: WaitlistRecord[] = [];
    for (const r of rows) {
      const w = await getById(r.id);
      if (w) out.push(w);
    }
    return out;
  }

  /**
   * R24 P11.D — marca una waitlist como expired (NO borra).
   * Si tiene `source_asig_id`, libera la ASIG (state='released',
   * released_at=now, released_reason='wl_expired'). Idempotente: si la WL ya no esta
   * en state='open', devuelve `{expired:false}`.
   *
   * @param id waitlist id
   * @param nowIso reloj controlado (opcional, default new Date())
   */
  async function expireWaitlist(id: string, nowIso?: string): Promise<WaitlistExpireResult> {
    const now = nowIso ?? new Date().toISOString();
    if (!db) {
      const w = fixture.get(id);
      if (!w) return { expired: false, asigReleased: false };
      if (w.state !== 'open') return { expired: false, asigReleased: false };
      w.state = 'expired';
      w.expiredAt = now;
      // Simular release de ASIG referenciada (fixture no gestiona stock_asignado,
      // pero igual reportamos la intencion para que tests de fixture validen).
      const asigReleased = w.sourceAsigId !== null && w.sourceAsigId !== '';
      return { expired: true, asigReleased };
    }
    return db.transaction().execute(async (trx) => {
      const rec = await trx
        .selectFrom('waitlists')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!rec) return { expired: false, asigReleased: false };
      if (rec.state !== 'open') return { expired: false, asigReleased: false };
      await trx
        .updateTable('waitlists')
        .set({ state: 'expired', expired_at: now })
        .where('id', '=', id)
        .execute();
      let asigReleased = false;
      if (rec.source_asig_id) {
        const upd = await trx
          .updateTable('stock_asignado')
          .set({ state: 'released', released_at: now, released_reason: 'wl_expired' })
          .where('id', '=', rec.source_asig_id)
          .where('released_at', 'is', null)
          .executeTakeFirst();
        asigReleased = Number(upd.numUpdatedRows) > 0;
      }
      return { expired: true, asigReleased };
    });
  }

  return {
    create,
    getById,
    listByVendor,
    markMaterialized,
    listStaleWaitlists,
    expireWaitlist,
    _fixtureReset(): void {
      fixture.clear();
    },
    /**
     * Fixture-only helper para tests: backdatea createdAt del waitlist.
     * Tambien reajusta expiresAt proporcionalmente si fue derivado del
     * source. No-op en DB-mode.
     */
    _fixtureBackdate(id: string, daysAgo: number): void {
      const w = fixture.get(id);
      if (!w) return;
      const newCreatedMs = Date.now() - daysAgo * 86_400_000;
      w.createdAt = new Date(newCreatedMs).toISOString();
      // Si expiresAt existia y es coherente con source TTL, re-derivarlo.
      if (w.source && WAITLIST_TTL_BY_SOURCE[w.source]) {
        const ttlDays = WAITLIST_TTL_BY_SOURCE[w.source]!;
        w.expiresAt = new Date(newCreatedMs + ttlDays * 86_400_000).toISOString();
      }
    },
  };
}

function cloneRec(rec: FixtureWaitlist): WaitlistRecord {
  return {
    id: rec.id,
    vendedorId: rec.vendedorId,
    clienteId: rec.clienteId,
    notas: rec.notas,
    createdAt: rec.createdAt,
    materializedPedidoId: rec.materializedPedidoId,
    materializedAt: rec.materializedAt,
    state: rec.state,
    expiredAt: rec.expiredAt,
    source: rec.source,
    expiresAt: rec.expiresAt,
    sourceAsigId: rec.sourceAsigId,
    items: rec.items.map((i) => ({ ...i })),
  };
}

export type WaitlistRepository = ReturnType<typeof createWaitlistRepository>;
