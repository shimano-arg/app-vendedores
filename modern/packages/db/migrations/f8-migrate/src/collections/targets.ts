/**
 * Transform & upsert: targets/{docId} + vdi_target_altas/{docId} -> PG.
 *
 * PK natural: (vendedor_id, year, month). Legacy docId preservado en
 * legacy_doc_id para cruzar vs Firestore durante paridad.
 */

import { z } from 'zod';
import {
  targetFsSchema,
  targetAltasFsSchema,
  type TargetFs,
  type TargetAltasFs,
} from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface TargetPg {
  vendedor_id: string;
  year: number;
  month: number;
  target_ars: number;
  target_reel: number | null;
  target_canas: number | null;
  target_lineas: number | null;
  target_visitas: number | null;
  updated_by: string | null;
  updated_by_email: string | null;
  legacy_doc_id: string;
  source_updated_at: string | null;
}

export interface TargetAltasPg {
  vendedor_id: string;
  year: number;
  month: number;
  alta_ids: string[];
  updated_by: string | null;
  legacy_firestore_id: string;
  source_updated_at: string | null;
}

export interface MigrateTargetsWriter {
  upsertTargets(rows: TargetPg[]): Promise<void>;
  upsertTargetAltas(rows: TargetAltasPg[]): Promise<void>;
}

export interface TargetsLookups {
  vendedoresById: Set<string>;
}

export interface MigrateTargetsResult {
  countInTargets: number;
  countInAltas: number;
  countOutTargets: number;
  countOutAltas: number;
  skippedTargets: number;
  skippedAltas: number;
  checksumTargetsIn: string;
  checksumTargetsOut: string;
}

export function transformTargets(
  records: unknown[],
  lookups: TargetsLookups,
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
): { rows: TargetPg[]; rawValidated: TargetFs[] } {
  const rows: TargetPg[] = [];
  const rawValidated: TargetFs[] = [];
  for (const rec of records) {
    const parsed = targetFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'targets',
        sourceDocId: readIdLike(rec, 'legacyDocId'),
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
        entity: 'targets',
        sourceDocId: t.legacyDocId,
        reasonCode: 'fk_vendedor_missing',
        reasonDetail: `vendorKey ${t.vendorKey} no existe en vendedores`,
        rawJson: rec,
      });
      continue;
    }
    rawValidated.push(t);
    rows.push({
      vendedor_id: t.vendorKey,
      year: t.year,
      month: t.month,
      target_ars: t.targetArs,
      target_reel: t.targetReel ?? null,
      target_canas: t.targetCanas ?? null,
      target_lineas: t.targetLineas ?? null,
      target_visitas: t.targetVisitas ?? null,
      updated_by: t.updatedBy ?? null,
      updated_by_email: t.updatedByEmail ?? null,
      legacy_doc_id: t.legacyDocId,
      source_updated_at: toIsoOrNull(t.updatedAt ?? null),
    });
  }
  return { rows, rawValidated };
}

export function transformTargetAltas(
  records: unknown[],
  lookups: TargetsLookups,
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
): { rows: TargetAltasPg[]; rawValidated: TargetAltasFs[] } {
  const rows: TargetAltasPg[] = [];
  const rawValidated: TargetAltasFs[] = [];
  for (const rec of records) {
    const parsed = targetAltasFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'target_altas',
        sourceDocId: readIdLike(rec, 'legacyDocId'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const a = parsed.data;
    if (!lookups.vendedoresById.has(a.vendorKey)) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'target_altas',
        sourceDocId: a.legacyDocId,
        reasonCode: 'fk_vendedor_missing',
        reasonDetail: `vendorKey ${a.vendorKey} no existe en vendedores`,
        rawJson: rec,
      });
      continue;
    }
    // Dedup dentro de alta_ids (trigger PG tambien lo rechaza).
    const unique = Array.from(new Set(a.altaIds));
    rawValidated.push(a);
    rows.push({
      vendedor_id: a.vendorKey,
      year: a.year,
      month: a.month,
      alta_ids: unique,
      updated_by: a.updatedBy ?? null,
      legacy_firestore_id: a.legacyDocId,
      source_updated_at: toIsoOrNull(a.updatedAt ?? null),
    });
  }
  return { rows, rawValidated };
}

export async function migrateTargets(
  targetsRecords: unknown[],
  altasRecords: unknown[],
  lookups: TargetsLookups,
  writer: MigrateTargetsWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
  },
): Promise<MigrateTargetsResult> {
  const beforeT = quarantine.countByEntity('targets');
  const beforeA = quarantine.countByEntity('target_altas');

  const t = transformTargets(
    targetsRecords,
    lookups,
    quarantine,
    options.runId,
    options.sourceSystem,
  );
  const a = transformTargetAltas(
    altasRecords,
    lookups,
    quarantine,
    options.runId,
    options.sourceSystem,
  );

  const afterT = quarantine.countByEntity('targets');
  const afterA = quarantine.countByEntity('target_altas');

  const checksumTargetsIn = checksumRecords(
    t.rawValidated as unknown as Array<Record<string, unknown>>,
    ['legacyDocId', 'vendorKey', 'year', 'month'],
  );
  const checksumTargetsOut = checksumRecords(
    t.rows as unknown as Array<Record<string, unknown>>,
    ['legacy_doc_id', 'vendedor_id', 'year', 'month'],
  );

  if (options.commit) {
    await writer.upsertTargets(t.rows);
    await writer.upsertTargetAltas(a.rows);
  }

  return {
    countInTargets: targetsRecords.length,
    countInAltas: altasRecords.length,
    countOutTargets: t.rows.length,
    countOutAltas: a.rows.length,
    skippedTargets: afterT - beforeT,
    skippedAltas: afterA - beforeA,
    checksumTargetsIn,
    checksumTargetsOut,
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
