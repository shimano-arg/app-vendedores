import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '@shimano/db';
import {
  NotificationSchema,
  NotificationCreateInputSchema,
  NotificationListQuerySchema,
  type Notification,
  type NotificationCreateInput,
  type NotificationListQuery,
} from '@shimano/shared';

/**
 * Repositorio de Notificaciones (R15 §9 Bloque C, modulo 7).
 *
 * Reglas invariantes:
 *   - Idempotencia via `(target_uid, idempotency_key)` unique.
 *     Si la combinacion ya existe, `sendNotification` retorna el
 *     registro existente con `created=false` y NO duplica.
 *   - Writes locales NUNCA mandan emails reales: solo persisten
 *     en `queued`. El worker job (fuera del scope R15 Bloque C)
 *     vacia la queue.
 *   - Permisos: modelado en API layer (target/from/admin/gerente).
 *
 * R24 P9 — PG-first: cuando db esta inyectado, todas las queries van
 * a PG (`notifications`). Cuando db=undefined (tests unit sin PG),
 * sigue habiendo un array in-memory mutable para preservar el
 * contrato de los tests; el seed-dev-full.ts puebla PG con 3-5 notifs
 * por usuario synth + idempotency keys estables.
 *
 * Deprecacion: el fallback in-memory se mantiene solo para los tests
 * existentes (`.repository.test.ts`). En rutas productivas la ruta
 * pasa `getDb()` del `db.ts`; con USE_PG=true el repo opera PG-only.
 */

export interface NotificationsRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListNotificationsResult {
  readonly data: readonly Notification[];
  readonly total: number;
}

export interface SendNotificationResult {
  readonly created: boolean;
  readonly notification: Notification;
}

function nextId(): string {
  return `notif-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createNotificationsRepository(deps: NotificationsRepoDeps = {}) {
  const { db } = deps;
  // R24 P9 — Array mutable in-memory. Vacio por default. Solo entra
  // en juego cuando db=undefined (tests unit sin PG). Produccion opera
  // contra PG via db inyectado.
  const mutable: Notification[] = [];

  return {
    async listNotifications(rawQuery: unknown): Promise<ListNotificationsResult> {
      const query: NotificationListQuery = NotificationListQuerySchema.parse(rawQuery);
      if (!db) {
        const all = mutable.filter((n) => {
          if (query.targetUid !== undefined && n.targetUid !== query.targetUid) return false;
          if (query.state !== undefined && n.state !== query.state) return false;
          if (query.type !== undefined && n.type !== query.type) return false;
          if (query.channel !== undefined && n.channel !== query.channel) return false;
          return true;
        });
        const sorted = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const page = sorted.slice(query.offset, query.offset + query.limit);
        return { data: page, total: sorted.length };
      }
      let qb = db.selectFrom('notifications').selectAll();
      let countQb = db.selectFrom('notifications').select((eb) => eb.fn.countAll<number>().as('n'));
      if (query.targetUid !== undefined) {
        qb = qb.where('target_uid', '=', query.targetUid);
        countQb = countQb.where('target_uid', '=', query.targetUid);
      }
      if (query.state !== undefined) {
        qb = qb.where('state', '=', query.state);
        countQb = countQb.where('state', '=', query.state);
      }
      if (query.type !== undefined) {
        qb = qb.where('type', '=', query.type);
        countQb = countQb.where('type', '=', query.type);
      }
      if (query.channel !== undefined) {
        qb = qb.where('channel', '=', query.channel);
        countQb = countQb.where('channel', '=', query.channel);
      }
      const rows = await qb
        .orderBy('created_at', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return { data: rows.map(rowToNotification), total };
    },

    async getById(id: string): Promise<Notification | null> {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null;
      if (!db) {
        return mutable.find((n) => n.id === id) ?? null;
      }
      const row = await db
        .selectFrom('notifications')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? rowToNotification(row) : null;
    },

    /**
     * R18 §10.7 — Claim atomico para worker. Toma hasta `limit`
     * queued ordenados por created_at ASC. Devuelve los records
     * SIN cambiar estado (el worker decide sent/failed segun resultado).
     *
     * En DB-mode hay que correr esto en una transaccion con FOR UPDATE
     * SKIP LOCKED para permitir multiples workers, pero asi como esta
     * (SELECT -> UPDATE separados) es safe en fixture y con un solo
     * worker.
     */
    async claimQueued(limit = 50): Promise<readonly Notification[]> {
      if (!db) {
        return mutable
          .filter((n) => n.state === 'queued')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .slice(0, limit);
      }
      // Transaccion para evitar dup process en multi-worker.
      return db.transaction().execute(async (trx) => {
        const rows = await trx
          .selectFrom('notifications')
          .select(['id'])
          .where('state', '=', 'queued')
          .orderBy('created_at', 'asc')
          .limit(limit)
          .forUpdate()
          .skipLocked()
          .execute();
        if (rows.length === 0) return [];
        const full = await trx
          .selectFrom('notifications')
          .selectAll()
          .where(
            'id',
            'in',
            rows.map((r) => r.id),
          )
          .execute();
        return full.map(rowToNotification);
      });
    },

    /**
     * Marca una notificacion como sent, con attempts incrementado.
     */
    async markSent(id: string): Promise<Notification | null> {
      const now = new Date().toISOString();
      if (!db) {
        const idx = mutable.findIndex((n) => n.id === id);
        if (idx === -1) return null;
        const existing = mutable[idx]!;
        const updated: Notification = {
          ...existing,
          state: 'sent',
          sentAt: now,
          attempts: existing.attempts + 1,
          updatedAt: now,
        };
        mutable[idx] = updated;
        return updated;
      }
      const row = await db
        .updateTable('notifications')
        .set({
          state: 'sent' as const,
          sent_at: now,
          attempts: sql<number>`attempts + 1`,
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      return row ? rowToNotification(row) : null;
    },

    /**
     * Marca como failed. Atrapa bumps de attempts via caller.
     */
    async markFailed(id: string, attempts: number): Promise<Notification | null> {
      const now = new Date().toISOString();
      if (!db) {
        const idx = mutable.findIndex((n) => n.id === id);
        if (idx === -1) return null;
        const existing = mutable[idx]!;
        const updated: Notification = {
          ...existing,
          state: 'failed',
          attempts,
          updatedAt: now,
        };
        mutable[idx] = updated;
        return updated;
      }
      const row = await db
        .updateTable('notifications')
        .set({ state: 'failed' as const, attempts })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      return row ? rowToNotification(row) : null;
    },

    /**
     * R20 Frente C §11 — marca una notificacion como leida por el target.
     *
     * Reglas:
     *   - Solo el target puede marcar (API-layer check via targetUid auth).
     *   - Idempotente: markAsRead sobre una ya leida devuelve el mismo
     *     registro sin cambiar readAt.
     *
     * Returns null si la notificacion no existe.
     */
    async markAsRead(id: string, targetUid: string): Promise<Notification | null> {
      const now = new Date().toISOString();
      if (!db) {
        const idx = mutable.findIndex((n) => n.id === id);
        if (idx === -1) return null;
        const existing = mutable[idx]!;
        if (existing.targetUid !== targetUid) {
          // Scope violation — caller debe manejar 403 via esta return null.
          return null;
        }
        if (existing.readAt) {
          // Idempotente: ya leida.
          return existing;
        }
        const updated: Notification = {
          ...existing,
          readAt: now,
          updatedAt: now,
        };
        mutable[idx] = updated;
        return updated;
      }
      const row = await db
        .updateTable('notifications')
        .set({ read_at: now })
        .where('id', '=', id)
        .where('target_uid', '=', targetUid)
        .returningAll()
        .executeTakeFirst();
      return row ? rowToNotification(row) : null;
    },

    /**
     * Crea un registro en `queued`. NO envia nada real.
     * Idempotency: (targetUid, idempotencyKey) unique:
     *   - Si ya existe, retorna el existente con `created=false`.
     *   - Si no existe, inserta y retorna `created=true`.
     */
    /**
     * Fixture-only reset. No-op en DB-mode.
     */
    _fixtureReset(): void {
      mutable.length = 0;
    },

    async sendNotification(rawInput: unknown): Promise<SendNotificationResult> {
      const input: NotificationCreateInput = NotificationCreateInputSchema.parse(rawInput);
      const now = new Date().toISOString();
      if (!db) {
        const existing = mutable.find(
          (n) => n.targetUid === input.targetUid && n.idempotencyKey === input.idempotencyKey,
        );
        if (existing) return { created: false, notification: existing };
        const notification: Notification = NotificationSchema.parse({
          id: nextId(),
          idempotencyKey: input.idempotencyKey,
          type: input.type,
          channel: input.channel,
          targetUid: input.targetUid,
          targetEmail: input.targetEmail,
          fromUid: input.fromUid,
          fromEmail: input.fromEmail,
          title: input.title,
          body: input.body,
          payload: input.payload,
          state: 'queued',
          sentAt: null,
          readAt: null,
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        });
        mutable.unshift(notification);
        return { created: true, notification };
      }
      // db-mode: SELECT -> si existe devolver; si no, INSERT con ON CONFLICT
      // DO NOTHING + re-SELECT. Esto garantiza race-safety por el unique
      // (target_uid, idempotency_key).
      const existing = await db
        .selectFrom('notifications')
        .selectAll()
        .where('target_uid', '=', input.targetUid)
        .where('idempotency_key', '=', input.idempotencyKey)
        .executeTakeFirst();
      if (existing) {
        return { created: false, notification: rowToNotification(existing) };
      }
      const inserted = await db
        .insertInto('notifications')
        .values({
          idempotency_key: input.idempotencyKey,
          type: input.type,
          channel: input.channel,
          target_uid: input.targetUid,
          target_email: input.targetEmail,
          from_uid: input.fromUid,
          from_email: input.fromEmail,
          title: input.title,
          body: input.body,
          payload: input.payload,
          state: 'queued',
          attempts: 0,
        })
        .onConflict((oc) => oc.columns(['target_uid', 'idempotency_key']).doNothing())
        .returningAll()
        .executeTakeFirst();
      if (inserted) {
        return { created: true, notification: rowToNotification(inserted) };
      }
      // Race: otra sesion lo inserto entre nuestro SELECT y nuestro INSERT.
      const rowNow = await db
        .selectFrom('notifications')
        .selectAll()
        .where('target_uid', '=', input.targetUid)
        .where('idempotency_key', '=', input.idempotencyKey)
        .executeTakeFirstOrThrow();
      return { created: false, notification: rowToNotification(rowNow) };
    },
  };
}

function toIso(d: Date | string | null | undefined): string {
  if (d == null) return new Date().toISOString();
  return typeof d === 'string' ? d : d.toISOString();
}

function toIsoNullable(d: Date | string | null | undefined): string | null {
  if (d == null) return null;
  return typeof d === 'string' ? d : d.toISOString();
}

function rowToNotification(row: {
  id: string;
  idempotency_key: string;
  type: Notification['type'];
  channel: Notification['channel'];
  target_uid: string;
  target_email: string | null;
  from_uid: string;
  from_email: string | null;
  title: string;
  body: string | null;
  payload: unknown;
  state: Notification['state'];
  sent_at: Date | string | null;
  read_at: Date | string | null;
  attempts: number;
  created_at: Date | string;
  updated_at: Date | string;
}): Notification {
  return NotificationSchema.parse({
    id: row.id,
    idempotencyKey: row.idempotency_key,
    type: row.type,
    channel: row.channel,
    targetUid: row.target_uid,
    targetEmail: row.target_email,
    fromUid: row.from_uid,
    fromEmail: row.from_email,
    title: row.title,
    body: row.body,
    payload: (row.payload as Notification['payload']) ?? null,
    state: row.state,
    sentAt: toIsoNullable(row.sent_at),
    readAt: toIsoNullable(row.read_at),
    attempts: row.attempts,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

export type NotificationsRepository = ReturnType<typeof createNotificationsRepository>;
