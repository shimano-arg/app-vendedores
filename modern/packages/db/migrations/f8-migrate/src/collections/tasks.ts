/**
 * Transform & upsert: tasks/{id} -> tasks (PG).
 *
 * Shape nota: visit_id legacy es string; en PG tasks.visit_id es UUID
 * de la tabla visits (post-migracion). Resolver via visitLegacyToUuid.
 */

import { z } from 'zod';
import { taskFsSchema, type TaskFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface TaskPg {
  id: string; // UUID
  legacy_firestore_id: string;
  vendedor_id: string;
  cliente_id: string | null;
  visit_id: string | null; // UUID (nullable)
  title: string;
  notes: string | null;
  state: 'pending' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'normal' | 'high';
  due_date: string | null;
  completed_at: string | null;
  created_by_uid: string;
  source_updated_at: string | null;
}

export interface MigrateTasksWriter {
  upsertMany(rows: TaskPg[]): Promise<void>;
}

export interface TasksLookups {
  clientesById: Set<string>;
  vendedoresById: Set<string>;
  visitLegacyToUuid: Map<string, string>;
}

export interface MigrateTasksResult {
  countIn: number;
  countOut: number;
  skippedCount: number;
  checksumIn: string;
  checksumOut: string;
}

export function transformTasks(
  records: unknown[],
  lookups: TasksLookups,
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
  genUuid: () => string,
): { rows: TaskPg[]; rawValidated: TaskFs[] } {
  const rows: TaskPg[] = [];
  const rawValidated: TaskFs[] = [];

  for (const rec of records) {
    const parsed = taskFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'tasks',
        sourceDocId: readIdLike(rec, 'id'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const t = parsed.data;

    if (!lookups.vendedoresById.has(t.vendorKey)) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'tasks',
        sourceDocId: t.id,
        reasonCode: 'fk_vendedor_missing',
        reasonDetail: `vendorKey ${t.vendorKey} no existe`,
        rawJson: rec,
      });
      continue;
    }

    // clienteId es optional en el schema PG (REFERENCES ... ON DELETE SET NULL).
    // Si no matchea, lo bajamos a null y lo logueamos como quarantine opcional.
    let clienteId: string | null = null;
    if (t.clienteId) {
      if (lookups.clientesById.has(t.clienteId)) {
        clienteId = t.clienteId;
      } else {
        quarantine.push({
          runId,
          sourceSystem,
          entity: 'tasks',
          sourceDocId: t.id,
          reasonCode: 'fk_cliente_optional_missing',
          reasonDetail: `clienteId ${t.clienteId} no matchea; migrado como NULL`,
          rawJson: rec,
        });
      }
    }

    // visit_id: resolver legacy -> UUID. Si no resuelve, NULL + warning.
    let visitUuid: string | null = null;
    if (t.visitId) {
      const uuid = lookups.visitLegacyToUuid.get(t.visitId);
      if (uuid) {
        visitUuid = uuid;
      } else {
        quarantine.push({
          runId,
          sourceSystem,
          entity: 'tasks',
          sourceDocId: t.id,
          reasonCode: 'fk_visit_missing',
          reasonDetail: `visitId ${t.visitId} no matchea; migrado como NULL`,
          rawJson: rec,
        });
      }
    }

    // state=done requiere completed_at; state=cancelled no admite completed_at.
    // Si el shape viola esto, quarantine.
    if (t.state === 'done' && !t.completedAt) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'tasks',
        sourceDocId: t.id,
        reasonCode: 'unknown_shape',
        reasonDetail: 'state=done sin completed_at',
        rawJson: rec,
      });
      continue;
    }
    if (t.state === 'cancelled' && t.completedAt) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'tasks',
        sourceDocId: t.id,
        reasonCode: 'unknown_shape',
        reasonDetail: 'state=cancelled con completed_at',
        rawJson: rec,
      });
      continue;
    }

    rawValidated.push(t);
    rows.push({
      id: genUuid(),
      legacy_firestore_id: t.id,
      vendedor_id: t.vendorKey,
      cliente_id: clienteId,
      visit_id: visitUuid,
      title: t.title,
      notes: t.notes ?? null,
      state: t.state,
      priority: t.priority,
      due_date: t.dueDate ?? null,
      completed_at: toIsoOrNull(t.completedAt ?? null),
      created_by_uid: t.createdByUid,
      source_updated_at: toIsoOrNull(t.updatedAt ?? null),
    });
  }

  return { rows, rawValidated };
}

export async function migrateTasks(
  records: unknown[],
  lookups: TasksLookups,
  writer: MigrateTasksWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
    genUuid: () => string;
  },
): Promise<MigrateTasksResult> {
  const before = quarantine.countByEntity('tasks');
  const { rows, rawValidated } = transformTasks(
    records,
    lookups,
    quarantine,
    options.runId,
    options.sourceSystem,
    options.genUuid,
  );
  const after = quarantine.countByEntity('tasks');

  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'vendorKey', 'title', 'state'],
  );
  const checksumOut = checksumRecords(
    rows as unknown as Array<Record<string, unknown>>,
    ['legacy_firestore_id', 'vendedor_id', 'title', 'state'],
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

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function flatZodErr(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
