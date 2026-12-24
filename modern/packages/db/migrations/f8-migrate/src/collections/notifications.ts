/**
 * Transform & upsert: notifications/{id} -> notifications (PG).
 *
 * Idempotencia: PK natural (target_uid, idempotency_key). Si hay duplicados
 * en la fuente con misma key: gana updatedAt mas reciente, el resto va a
 * quarantine con reasonCode='dup_natural_key'.
 */

import { z } from 'zod';
import { notificationFsSchema, type NotificationFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface NotificationPg {
  id: string; // UUID generado
  legacy_firestore_id: string;
  idempotency_key: string;
  type: string;
  channel: 'email' | 'in_app' | 'push';
  target_uid: string;
  target_email: string | null;
  from_uid: string;
  from_email: string | null;
  title: string;
  body: string | null;
  payload: Record<string, unknown> | null;
  state: 'queued' | 'sent' | 'failed' | 'skipped';
  sent_at: string | null;
  read_at: string | null;
  attempts: number;
  source_updated_at: string | null;
}

export interface MigrateNotificationsWriter {
  upsertMany(rows: NotificationPg[]): Promise<void>;
}

export interface MigrateNotificationsResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  checksumIn: string;
  checksumOut: string;
}

export function transformNotifications(
  records: unknown[],
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
  genUuid: () => string,
): { rows: NotificationPg[]; rawValidated: NotificationFs[] } {
  const validated: NotificationFs[] = [];

  for (const rec of records) {
    const parsed = notificationFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'notifications',
        sourceDocId: readIdLike(rec, 'id'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const n = parsed.data;
    // Reglas de consistencia (notifications_sent_requires_sent_at etc.).
    const violatesConsistency =
      (n.state === 'sent' && !n.sentAt) ||
      (n.state === 'sent' && n.attempts === 0) ||
      (n.state === 'queued' && n.attempts > 0) ||
      (n.state === 'skipped' && n.sentAt);
    if (violatesConsistency) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'notifications',
        sourceDocId: n.id,
        reasonCode: 'unknown_shape',
        reasonDetail: `state=${n.state} inconsistente con sent_at/attempts`,
        rawJson: rec,
      });
      continue;
    }
    validated.push(n);
  }

  // Dedup por (target_uid, idempotency_key): gana updatedAt mas reciente.
  const byKey = new Map<string, NotificationFs>();
  for (const n of validated) {
    const k = `${n.targetUid}|${n.idempotencyKey}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, n);
    } else {
      const pt = toDate(prev.updatedAt ?? null);
      const nt = toDate(n.updatedAt ?? null);
      if (nt && (!pt || nt > pt)) {
        byKey.set(k, n);
        quarantine.push({
          runId,
          sourceSystem,
          entity: 'notifications',
          sourceDocId: prev.id,
          reasonCode: 'dup_natural_key',
          reasonDetail: `dup (target_uid,idempotency_key); ganador=${n.id}`,
          rawJson: prev,
        });
      } else {
        quarantine.push({
          runId,
          sourceSystem,
          entity: 'notifications',
          sourceDocId: n.id,
          reasonCode: 'dup_natural_key',
          reasonDetail: `dup (target_uid,idempotency_key); perdedor vs ${prev.id}`,
          rawJson: n,
        });
      }
    }
  }

  const winners = Array.from(byKey.values());
  const rows: NotificationPg[] = winners.map((n) => ({
    id: genUuid(),
    legacy_firestore_id: n.id,
    idempotency_key: n.idempotencyKey,
    type: n.type,
    channel: n.channel,
    target_uid: n.targetUid,
    target_email: n.targetEmail ?? null,
    from_uid: n.fromUid,
    from_email: n.fromEmail ?? null,
    title: n.title,
    body: n.body ?? null,
    payload: (n.payload ?? null) as Record<string, unknown> | null,
    state: n.state,
    sent_at: toIsoOrNull(n.sentAt ?? null),
    read_at: toIsoOrNull(n.readAt ?? null),
    attempts: n.attempts,
    source_updated_at: toIsoOrNull(n.updatedAt ?? null),
  }));

  return { rows, rawValidated: winners };
}

export async function migrateNotifications(
  records: unknown[],
  writer: MigrateNotificationsWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
    genUuid: () => string;
  },
): Promise<MigrateNotificationsResult> {
  const before = quarantine.countByEntity('notifications');
  const { rows, rawValidated } = transformNotifications(
    records,
    quarantine,
    options.runId,
    options.sourceSystem,
    options.genUuid,
  );
  const after = quarantine.countByEntity('notifications');

  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'targetUid', 'idempotencyKey', 'type'],
  );
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['legacy_firestore_id', 'target_uid', 'idempotency_key', 'type'],
  );

  if (options.commit) {
    await writer.upsertMany(rows);
  }

  return {
    countIn: records.length,
    countOut: rows.length,
    skippedCount: after - before,
    checksumIn,
    checksumOut,
  };
}

function readIdLike(rec: unknown, key: string): string | null {
  if (typeof rec === 'object' && rec !== null && key in rec) {
    const v = (rec as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : null;
  }
  return null;
}

function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  const d = toDate(v);
  return d?.toISOString() ?? null;
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
