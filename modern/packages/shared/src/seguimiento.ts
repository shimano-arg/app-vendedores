import { z } from 'zod';

/**
 * R15 §9 Bloque C — Modulo 6 "Seguimiento comercial".
 *
 * Inventario legacy (index.html + firestore.rules):
 *   - `visits/{visitId}`: visita presencial o contacto rapido a tienda/cliente.
 *     Fields clave (segun `submitQuickVisita` + reglas Firestore):
 *       - ownerUid, ownerEmail, vendor, createdByUid, createdByEmail,
 *         createdByDisplayName, onBehalfOf
 *       - interactionType ('visita' | 'contacto'), formaContacto, tipo
 *       - provincia, localidad, tienda
 *       - tipo/local/tamano/fidelidad/especializacion/canalCompra/relevancia
 *         (eran dropdowns legacy; aqui se degradan a texto libre acotado).
 *       - pop, necesidadPuntual, oportunidad, masVendido, masPreguntan,
 *         ayudaTienda, frenteLocal, tipoVenta, competencia, comentario
 *       - fecha (YYYY-MM-DD), mes, anio, quickMode
 *       - gps: gpsStatus, gpsLat, gpsLon, gpsAccuracy, gpsCapturedAt,
 *         gpsDistanceM, gpsRefLat, gpsRefLon, gpsRefSource, gpsError
 *   - Fotos (si las hubiera): se persiste SOLO una referencia + metadata
 *     en el schema. La migracion fisica a Cloud Storage es scope del ADR
 *     separado R6 §6 (visits-cloud-storage), NO acá.
 *
 * Permisos (firestore.rules match /visits/{visitId}):
 *   - get: reader (lectura amplia).
 *   - list: admin/gerente/interno, o vendor con ownsDoc.
 *   - create: admin/gerente/vendor/interno (ownerUid === auth.uid), o
 *     interno-on-behalf de VDE pareja.
 *   - update/delete: admin/gerente, o owner (vendor/interno), o interno
 *     on-behalf de VDE.
 *
 * Follow-ups / Tasks (collection `follow_ups` o `tasks`):
 *   - NO existe collection dedicada en el legacy actual. El recordatorio
 *     del vendedor vive en `visits.comentario` o en la pestaña Agenda
 *     (reportes manuales). Este Bloque C introduce la tabla `tasks`
 *     dedicada para separar el recordatorio accionable de la visita
 *     historica.
 */

// ------------------------------------------------------------------
// Visit
// ------------------------------------------------------------------

/**
 * `interactionType`: visita presencial o contacto rapido (telefonico/wpp).
 * El legacy tenia `tipo: 'QUICK' | ...` donde QUICK era un flag. Aqui el
 * flag se deriva: `interactionType === 'contacto'` <=> legacy quickMode.
 */
export const VisitInteractionTypeSchema = z.enum(['visita', 'contacto']);
export type VisitInteractionType = z.infer<typeof VisitInteractionTypeSchema>;

/**
 * GPS payload. Todo opcional (visita puede haberse cargado sin GPS).
 * accuracy en metros, distanceM es la distancia al punto de referencia
 * SAP del cliente (si se disparo validacion).
 */
export const VisitGpsSchema = z.object({
  status: z.enum(['ok', 'denied', 'skipped-quick', 'error', 'unavailable']).nullable(),
  lat: z.number().min(-90).max(90).nullable(),
  lon: z.number().min(-180).max(180).nullable(),
  accuracyM: z.number().nonnegative().nullable(),
  capturedAt: z.string().datetime().nullable(),
  distanceM: z.number().nonnegative().nullable(),
  refLat: z.number().min(-90).max(90).nullable(),
  refLon: z.number().min(-180).max(180).nullable(),
  refSource: z.string().max(64).nullable(),
  error: z.string().max(256).nullable(),
});
export type VisitGps = z.infer<typeof VisitGpsSchema>;

/**
 * Referencia a una foto. La foto en si vive en Cloud Storage
 * (bucket + path), NO en PG. Este schema solo persiste metadata.
 * Scope cerrado en ADR visits-cloud-storage — aca solo contrato.
 */
export const VisitPhotoRefSchema = z.object({
  storagePath: z.string().min(1).max(512),
  bucket: z.string().min(1).max(128),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic']),
  sizeBytes: z.number().int().positive().max(20 * 1024 * 1024), // 20 MB max
  capturedAt: z.string().datetime().nullable(),
  // sha256 opcional (dedupe futuro). 64 hex chars.
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});
export type VisitPhotoRef = z.infer<typeof VisitPhotoRefSchema>;

export const VisitSchema = z.object({
  id: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64),
  vendedorId: z.string().min(1).max(64),

  interactionType: VisitInteractionTypeSchema,
  formaContacto: z.string().max(32).nullable(),

  /** Owner del seguimiento (quien lo hizo "suyo" en el pipeline). */
  ownerUid: z.string().min(1).max(128),
  /** Quien creo el registro (puede ser interno on-behalf de VDE). */
  createdByUid: z.string().min(1).max(128),
  onBehalfOf: z.boolean(),

  /** Fecha calendario de la visita (ISO YYYY-MM-DD). */
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),

  tienda: z.string().min(1).max(256),
  provincia: z.string().max(64).nullable(),
  localidad: z.string().max(128).nullable(),

  /** Texto libre acotado. Legacy traia enums pero se degradan a str. */
  comentario: z.string().max(2000).nullable(),

  gps: VisitGpsSchema.nullable(),
  photos: z.array(VisitPhotoRefSchema).max(20),

  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Visit = z.infer<typeof VisitSchema>;

export const VisitCreateInputSchema = VisitSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  // En create: photos default [], gps default null.
  photos: z.array(VisitPhotoRefSchema).max(20).default([]),
  gps: VisitGpsSchema.nullable().default(null),
  formaContacto: z.string().max(32).nullable().default(null),
  provincia: z.string().max(64).nullable().default(null),
  localidad: z.string().max(128).nullable().default(null),
  comentario: z.string().max(2000).nullable().default(null),
});
export type VisitCreateInput = z.infer<typeof VisitCreateInputSchema>;

export const VisitListQuerySchema = z.object({
  vendedorId: z.string().min(1).max(64).optional(),
  clienteId: z.string().min(1).max(64).optional(),
  interactionType: VisitInteractionTypeSchema.optional(),
  fechaFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fechaTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type VisitListQuery = z.infer<typeof VisitListQuerySchema>;

export const VisitListResponseSchema = z.object({
  data: z.array(VisitSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type VisitListResponse = z.infer<typeof VisitListResponseSchema>;

// ------------------------------------------------------------------
// Task / Follow-up
// ------------------------------------------------------------------

/**
 * Task es el recordatorio accionable del vendedor:
 *   "llamar a tienda X el jueves", "reagendar visita", "pasar catalogo".
 *
 * En legacy vive implicito en:
 *   - visits.comentario (texto libre).
 *   - pestaña "Reagendados" del tablero rutas.
 *   - mensajes personales.
 *
 * Esta tabla separa el recordatorio de la visita historica (una visita
 * puede generar N tasks; una task puede no venir de ninguna visita).
 */
export const TaskStateSchema = z.enum([
  'pending',
  'in_progress',
  'done',
  'cancelled',
]);
export type TaskState = z.infer<typeof TaskStateSchema>;

export const TaskPrioritySchema = z.enum(['low', 'normal', 'high']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const TaskSchema = z.object({
  id: z.string().min(1).max(64),
  vendedorId: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64).nullable(),
  visitId: z.string().min(1).max(64).nullable(),
  title: z.string().min(1).max(256),
  notes: z.string().max(2000).nullable(),
  state: TaskStateSchema,
  priority: TaskPrioritySchema,
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  completedAt: z.string().datetime().nullable(),
  createdByUid: z.string().min(1).max(128),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskCreateInputSchema = TaskSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  completedAt: true,
}).extend({
  state: TaskStateSchema.default('pending'),
  priority: TaskPrioritySchema.default('normal'),
  notes: z.string().max(2000).nullable().default(null),
  clienteId: z.string().min(1).max(64).nullable().default(null),
  visitId: z.string().min(1).max(64).nullable().default(null),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
});
export type TaskCreateInput = z.infer<typeof TaskCreateInputSchema>;

export const TaskListQuerySchema = z.object({
  vendedorId: z.string().min(1).max(64).optional(),
  state: TaskStateSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  dueBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type TaskListQuery = z.infer<typeof TaskListQuerySchema>;

export const TaskListResponseSchema = z.object({
  data: z.array(TaskSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>;

// ------------------------------------------------------------------
// Agenda = vista derivada (visitas + tasks) ordenada por fecha.
// ------------------------------------------------------------------

export const AgendaItemKindSchema = z.enum(['visit', 'task']);
export type AgendaItemKind = z.infer<typeof AgendaItemKindSchema>;

/**
 * Item agendado. Union discriminada por `kind`.
 * - visit: fecha = visit.fecha.
 * - task: fecha = task.dueDate (si existe) o null.
 */
export const AgendaItemSchema = z.object({
  kind: AgendaItemKindSchema,
  id: z.string().min(1).max(64),
  vendedorId: z.string().min(1).max(64),
  clienteId: z.string().min(1).max(64).nullable(),
  /** YYYY-MM-DD (del evento). Para tasks sin dueDate, null. */
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  title: z.string().min(1).max(256),
  state: z.string().max(32),
  priority: TaskPrioritySchema.nullable(),
});
export type AgendaItem = z.infer<typeof AgendaItemSchema>;

export const AgendaResponseSchema = z.object({
  data: z.array(AgendaItemSchema),
  rangeFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rangeTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type AgendaResponse = z.infer<typeof AgendaResponseSchema>;

export const AgendaQuerySchema = z.object({
  vendedorId: z.string().min(1).max(64).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type AgendaQuery = z.infer<typeof AgendaQuerySchema>;
