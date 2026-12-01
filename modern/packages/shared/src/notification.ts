import { z } from 'zod';

/**
 * R15 §9 Bloque C — Modulo 7 "Notificaciones".
 *
 * Inventario legacy:
 *   - `scripts/notify_waitlist_new.py` (cron 5 min): lee
 *     revision_waitlist, manda email via Gmail SMTP, marca
 *     `notifiedEmailAt`.
 *     - Destinatarios por rol:
 *       * VDE Gonzalo/Federico     -> gerente + VDI pareja Ioannis.
 *       * VDE Mauricio             -> gerente + VDI pareja Santiago.
 *       * Otros roles (VDI/admin)  -> skip + marca `notifiedEmailSkipped='not_vde'`.
 *   - `functions/` CF notificaciones (shape definido en firestore.rules
 *     match /notifications/{docId}):
 *     - Creator: fromUid/fromEmail/fromName/fromDisplayName/createdByUid/createdByEmail
 *     - Target:  targetUid/targetEmail/derivedToUid/derivedToEmail
 *     - Content: type/subtype/title/body/message/description
 *     - Payload: tienda/localidad/provincia/vendor/mes/anio/clientName/
 *                rendicionId/pedidoId/minutesInPending/ageMinutes/relatedTaskId/
 *                applicationId/comercio/images/targetName
 *     - Approval: approvedBy/approvedByEmail/rejectedBy/rejectedByEmail
 *     - State:    status/read (update por target solo puede tocar
 *                 status/doneAt/readAt/read).
 *   - Idempotency: en legacy la clave de-dupe es el `docId` + flag
 *     `notifiedEmailAt`. Aqui usamos `idempotency_key` explicito
 *     (hash del evento) + `(target_uid, idempotency_key)` unique.
 *
 * Trigger conditions (cuando se emite):
 *   - waitlist nueva (VDE carga planilla)         -> email pareja + gerente.
 *   - pedido confirmado > 10 min pending          -> auto_confirm notif.
 *   - rendicion aprobada/rechazada                -> email solicitante.
 *   - alta cliente aprobada/rechazada             -> email alta.
 *   - stock asignado liberado                     -> notif in-app al VDE.
 *
 * Restricciones:
 *   - NO enviar notificaciones reales (R15 Bloque C).
 *   - NO SMTP prod writes.
 *   - Worker job diferido: modulo expone solo encolado + listar.
 *     El proceso que vacia la queue vive fuera de este Bloque.
 */

export const NotificationChannelSchema = z.enum(['email', 'in_app', 'push']);
export type NotificationChannel = z.infer<typeof NotificationChannelSchema>;

/**
 * Lista cerrada de `type` admitidos. Derivada de los call-sites legacy
 * + nuevos eventos del modelo modern. Any `type` no listado -> Zod
 * invalid_enum (rechazo defensivo).
 */
export const NotificationTypeSchema = z.enum([
  'waitlist_new',
  'waitlist_resolved',
  'pedido_confirmed',
  'pedido_pending_aged',
  'pedido_cancelled',
  'rendicion_approved',
  'rendicion_rejected',
  'alta_cliente_approved',
  'alta_cliente_rejected',
  'stock_asig_released',
  'task_assigned',
  'task_due_soon',
  // generico: para extensiones no triviales. Requiere body descriptivo.
  'generic',
]);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationStateSchema = z.enum([
  'queued',   // creada, pendiente de procesar
  'sent',     // worker la envio (email / in-app push)
  'failed',   // worker fallo >= N reintentos
  'skipped',  // target no aplica (ej. no_vde en legacy).
]);
export type NotificationState = z.infer<typeof NotificationStateSchema>;

/**
 * Payload opcional. Shape libre pero acotado:
 *  - Record<string, string | number | boolean | null>
 *  - 32 keys max, cada valor <= 1024 chars de string serializado.
 * Nota: NO guardar PII sensible aqui (ver CLAUDE.md §70).
 */
export const NotificationPayloadSchema = z
  .record(z.string(), z.union([z.string().max(1024), z.number(), z.boolean(), z.null()]))
  .refine((v) => Object.keys(v).length <= 32, {
    message: 'payload cannot exceed 32 keys',
  });
export type NotificationPayload = z.infer<typeof NotificationPayloadSchema>;

export const NotificationSchema = z.object({
  id: z.string().min(1).max(64),
  /** Identificador estable para dedupe. Hash de (type + target + ref). */
  idempotencyKey: z.string().min(1).max(128),
  type: NotificationTypeSchema,
  channel: NotificationChannelSchema,
  targetUid: z.string().min(1).max(128),
  targetEmail: z.string().email().max(256).nullable(),
  fromUid: z.string().min(1).max(128),
  fromEmail: z.string().email().max(256).nullable(),
  title: z.string().min(1).max(256),
  body: z.string().max(4000).nullable(),
  payload: NotificationPayloadSchema.nullable(),
  state: NotificationStateSchema,
  /** Timestamp en que el worker la marco como sent. */
  sentAt: z.string().datetime().nullable(),
  /** Timestamp en que el target la marco como leida. */
  readAt: z.string().datetime().nullable(),
  /** Contador de intentos del worker (para retry). */
  attempts: z.number().int().nonnegative().max(32),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationCreateInputSchema = NotificationSchema.omit({
  id: true,
  state: true,
  sentAt: true,
  readAt: true,
  attempts: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  channel: NotificationChannelSchema.default('email'),
  body: z.string().max(4000).nullable().default(null),
  payload: NotificationPayloadSchema.nullable().default(null),
  targetEmail: z.string().email().max(256).nullable().default(null),
  fromEmail: z.string().email().max(256).nullable().default(null),
});
export type NotificationCreateInput = z.infer<typeof NotificationCreateInputSchema>;

export const NotificationListQuerySchema = z.object({
  targetUid: z.string().min(1).max(128).optional(),
  state: NotificationStateSchema.optional(),
  type: NotificationTypeSchema.optional(),
  channel: NotificationChannelSchema.optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuerySchema>;

export const NotificationListResponseSchema = z.object({
  data: z.array(NotificationSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type NotificationListResponse = z.infer<typeof NotificationListResponseSchema>;

export const NotificationSendResponseSchema = z.object({
  /** True si se creo el registro. False si colisiono con idempotency_key. */
  created: z.boolean(),
  notification: NotificationSchema,
});
export type NotificationSendResponse = z.infer<typeof NotificationSendResponseSchema>;
