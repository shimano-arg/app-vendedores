/**
 * Transform & upsert: visits/{id} -> visits + visit_photos (PG).
 *
 * Shape shim (R17 §10 F.9):
 *   - Legacy puede tener photos[] embedded en el doc, O
 *   - photos como subcoleccion /visits/{id}/photos (no leida aqui).
 *
 * Soportamos AMBOS: si photos[] viene, migramos; si no, warning + 0 fotos.
 * El test F.9 cubre ambos shapes.
 */

import { z } from 'zod';
import { visitFsSchema, type VisitFs, type VisitPhotoFs } from '../zod-schemas.js';
import { checksumRecords } from '../checksum.js';
import { QuarantineBucket } from '../quarantine.js';

export interface VisitPg {
  id: string; // UUID generado
  legacy_firestore_id: string;
  cliente_id: string;
  vendedor_id: string;
  interaction_type: 'visita' | 'contacto';
  forma_contacto: string | null;
  owner_uid: string;
  created_by_uid: string;
  on_behalf_of: boolean;
  fecha: string;
  tienda: string;
  provincia: string | null;
  localidad: string | null;
  comentario: string | null;
  gps_status: string | null;
  gps_lat: number | null;
  gps_lon: number | null;
  gps_accuracy_m: number | null;
  gps_captured_at: string | null;
  gps_distance_m: number | null;
  gps_ref_lat: number | null;
  gps_ref_lon: number | null;
  gps_ref_source: string | null;
  gps_error: string | null;
  source_updated_at: string | null;
}

export interface VisitPhotoPg {
  id: string;
  visit_id: string;
  storage_path: string;
  bucket: string;
  mime_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic';
  size_bytes: number;
  captured_at: string | null;
  sha256: string | null;
}

export interface MigrateVisitsWriter {
  upsertVisits(rows: VisitPg[]): Promise<void>;
  upsertPhotos(rows: VisitPhotoPg[]): Promise<void>;
}

export interface VisitsLookups {
  clientesById: Set<string>;
  vendedoresById: Set<string>;
}

export interface MigrateVisitsResult {
  countIn: number;
  countOutVisits: number;
  countOutPhotos: number;
  skippedCount: number;
  checksumIn: string;
  checksumOut: string;
}

export function transformVisits(
  records: unknown[],
  lookups: VisitsLookups,
  quarantine: QuarantineBucket,
  runId: string,
  sourceSystem: 'firestore' | 'fixtures' | 'emulator',
  genUuid: () => string,
): { visits: VisitPg[]; photos: VisitPhotoPg[]; rawValidated: VisitFs[] } {
  const visits: VisitPg[] = [];
  const photos: VisitPhotoPg[] = [];
  const rawValidated: VisitFs[] = [];

  for (const rec of records) {
    const parsed = visitFsSchema.safeParse(rec);
    if (!parsed.success) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'visits',
        sourceDocId: readIdLike(rec, 'id'),
        reasonCode: 'zod_invalid',
        reasonDetail: flatZodErr(parsed.error),
        rawJson: rec,
      });
      continue;
    }
    const v = parsed.data;

    if (!lookups.clientesById.has(v.clienteId)) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'visits',
        sourceDocId: v.id,
        reasonCode: 'fk_cliente_missing',
        reasonDetail: `clienteId ${v.clienteId} no existe`,
        rawJson: rec,
      });
      continue;
    }
    if (!lookups.vendedoresById.has(v.vendorKey)) {
      quarantine.push({
        runId,
        sourceSystem,
        entity: 'visits',
        sourceDocId: v.id,
        reasonCode: 'fk_vendedor_missing',
        reasonDetail: `vendorKey ${v.vendorKey} no existe`,
        rawJson: rec,
      });
      continue;
    }

    const newVisitId = genUuid();
    rawValidated.push(v);
    visits.push({
      id: newVisitId,
      legacy_firestore_id: v.id,
      cliente_id: v.clienteId,
      vendedor_id: v.vendorKey,
      interaction_type: v.interactionType,
      forma_contacto: v.formaContacto ?? null,
      owner_uid: v.ownerUid,
      created_by_uid: v.createdByUid,
      on_behalf_of: v.onBehalfOf,
      fecha: v.fecha,
      tienda: v.tienda,
      provincia: v.provincia ?? null,
      localidad: v.localidad ?? null,
      comentario: v.comentario ?? null,
      gps_status: v.gpsStatus ?? null,
      gps_lat: v.gpsLat ?? null,
      gps_lon: v.gpsLon ?? null,
      gps_accuracy_m: v.gpsAccuracyM ?? null,
      gps_captured_at: toIsoOrNull(v.gpsCapturedAt ?? null),
      gps_distance_m: v.gpsDistanceM ?? null,
      gps_ref_lat: v.gpsRefLat ?? null,
      gps_ref_lon: v.gpsRefLon ?? null,
      gps_ref_source: v.gpsRefSource ?? null,
      gps_error: v.gpsError ?? null,
      source_updated_at: toIsoOrNull(v.updatedAt ?? null),
    });

    // Photos embedded[]. Cap 20 (trigger PG tambien lo rechaza).
    const embPhotos: VisitPhotoFs[] = v.photos ?? [];
    embPhotos.slice(0, 20).forEach((p) => {
      photos.push({
        id: genUuid(),
        visit_id: newVisitId,
        storage_path: p.storagePath,
        bucket: p.bucket,
        mime_type: p.mimeType,
        size_bytes: p.sizeBytes,
        captured_at: toIsoOrNull(p.capturedAt ?? null),
        sha256: p.sha256 ?? null,
      });
    });
  }

  return { visits, photos, rawValidated };
}

export async function migrateVisits(
  records: unknown[],
  lookups: VisitsLookups,
  writer: MigrateVisitsWriter,
  quarantine: QuarantineBucket,
  options: {
    commit: boolean;
    runId: string;
    sourceSystem: 'firestore' | 'fixtures' | 'emulator';
    genUuid: () => string;
  },
): Promise<MigrateVisitsResult> {
  const before = quarantine.countByEntity('visits');
  const { visits, photos, rawValidated } = transformVisits(
    records,
    lookups,
    quarantine,
    options.runId,
    options.sourceSystem,
    options.genUuid,
  );
  const after = quarantine.countByEntity('visits');

  const checksumIn = checksumRecords(
    rawValidated as unknown as Array<Record<string, unknown>>,
    ['id', 'clienteId', 'vendorKey', 'fecha'],
  );
  const checksumOut = checksumRecords(
    visits as unknown as Array<Record<string, unknown>>,
    ['legacy_firestore_id', 'cliente_id', 'vendedor_id', 'fecha'],
  );

  if (options.commit) {
    await writer.upsertVisits(visits);
    await writer.upsertPhotos(photos);
  }

  return {
    countIn: records.length,
    countOutVisits: visits.length,
    countOutPhotos: photos.length,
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
