import type { Kysely } from 'kysely';
import type { Database } from '@shimano/db';
import {
  VisitSchema,
  VisitCreateInputSchema,
  VisitListQuerySchema,
  TaskSchema,
  TaskCreateInputSchema,
  TaskListQuerySchema,
  AgendaQuerySchema,
  AgendaItemSchema,
  FIXTURE_VISITS,
  FIXTURE_TASKS,
  type Visit,
  type VisitCreateInput,
  type VisitListQuery,
  type Task,
  type TaskCreateInput,
  type AgendaItem,
  type AgendaQuery,
} from '@shimano/shared';

/**
 * Repositorio de Seguimiento comercial (R15 §9 Bloque C, modulo 6).
 *
 * Patron: igual que clientes.repository.ts
 * - Zod validation en boundary (parse + rechazo defensive).
 * - Modo dual: Postgres real si `db` injected, sino fixtures.
 * - Vendor isolation: aplicado en API layer (requireRole +
 *   assertVendorScope). Este repo filtra por vendedorId si viene
 *   en el query (defense-in-depth).
 *
 * NO maneja fotos aqui: `photos` viene siempre vacio en fixture-mode
 * y se materializa via JOIN cuando llegue el adapter DB (ADR R6 §6).
 */

export interface SeguimientoRepoDeps {
  readonly db?: Kysely<Database>;
}

export interface ListVisitsResult {
  readonly data: readonly Visit[];
  readonly total: number;
}

export interface ListTasksResult {
  readonly data: readonly Task[];
  readonly total: number;
}

export interface AgendaResult {
  readonly data: readonly AgendaItem[];
  readonly rangeFrom: string;
  readonly rangeTo: string;
}

// --------- helpers fixture-mode ---------

function filterVisitsFixtures(query: VisitListQuery): readonly Visit[] {
  return FIXTURE_VISITS.filter((v) => {
    if (query.vendedorId !== undefined && v.vendedorId !== query.vendedorId) return false;
    if (query.clienteId !== undefined && v.clienteId !== query.clienteId) return false;
    if (query.interactionType !== undefined && v.interactionType !== query.interactionType) return false;
    if (query.fechaFrom !== undefined && v.fecha < query.fechaFrom) return false;
    if (query.fechaTo !== undefined && v.fecha > query.fechaTo) return false;
    return true;
  });
}

function nextId(prefix: string): string {
  // Fixture-mode id (no colision con ids existentes ni con UUIDs reales).
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Nota: fixture-mode mantiene state en-memory `mutableVisits` /
 * `mutableTasks` para que los tests de POST verifiquen que el
 * registro aparece en el GET subsiguiente. NO persiste entre runs.
 */
export function createSeguimientoRepository(deps: SeguimientoRepoDeps = {}) {
  const { db } = deps;
  const mutableVisits: Visit[] = FIXTURE_VISITS.map((v) => ({ ...v }));
  const mutableTasks: Task[] = FIXTURE_TASKS.map((t) => ({ ...t }));

  return {
    // -------- Visits --------

    async listVisits(rawQuery: unknown): Promise<ListVisitsResult> {
      const query = VisitListQuerySchema.parse(rawQuery);
      if (!db) {
        const all = mutableVisits.filter((v) => {
          if (query.vendedorId !== undefined && v.vendedorId !== query.vendedorId) return false;
          if (query.clienteId !== undefined && v.clienteId !== query.clienteId) return false;
          if (query.interactionType !== undefined && v.interactionType !== query.interactionType) return false;
          if (query.fechaFrom !== undefined && v.fecha < query.fechaFrom) return false;
          if (query.fechaTo !== undefined && v.fecha > query.fechaTo) return false;
          return true;
        });
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }
      // db-mode:
      let qb = db.selectFrom('visits').selectAll();
      let countQb = db.selectFrom('visits').select((eb) => eb.fn.countAll<number>().as('n'));
      if (query.vendedorId !== undefined) {
        qb = qb.where('vendedor_id', '=', query.vendedorId);
        countQb = countQb.where('vendedor_id', '=', query.vendedorId);
      }
      if (query.clienteId !== undefined) {
        qb = qb.where('cliente_id', '=', query.clienteId);
        countQb = countQb.where('cliente_id', '=', query.clienteId);
      }
      if (query.interactionType !== undefined) {
        qb = qb.where('interaction_type', '=', query.interactionType);
        countQb = countQb.where('interaction_type', '=', query.interactionType);
      }
      if (query.fechaFrom !== undefined) {
        qb = qb.where('fecha', '>=', query.fechaFrom);
        countQb = countQb.where('fecha', '>=', query.fechaFrom);
      }
      if (query.fechaTo !== undefined) {
        qb = qb.where('fecha', '<=', query.fechaTo);
        countQb = countQb.where('fecha', '<=', query.fechaTo);
      }
      const rows = await qb
        .orderBy('fecha', 'desc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      const data = rows.map(rowToVisit);
      return { data, total };
    },

    async getVisitById(id: string): Promise<Visit | null> {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null;
      if (!db) {
        return mutableVisits.find((v) => v.id === id) ?? null;
      }
      const row = await db
        .selectFrom('visits')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? rowToVisit(row) : null;
    },

    async createVisit(rawInput: unknown): Promise<Visit> {
      const input: VisitCreateInput = VisitCreateInputSchema.parse(rawInput);
      const now = new Date().toISOString();
      if (!db) {
        const visit: Visit = VisitSchema.parse({
          id: nextId('visit'),
          clienteId: input.clienteId,
          vendedorId: input.vendedorId,
          interactionType: input.interactionType,
          formaContacto: input.formaContacto,
          ownerUid: input.ownerUid,
          createdByUid: input.createdByUid,
          onBehalfOf: input.onBehalfOf,
          fecha: input.fecha,
          tienda: input.tienda,
          provincia: input.provincia,
          localidad: input.localidad,
          comentario: input.comentario,
          gps: input.gps,
          photos: input.photos,
          createdAt: now,
          updatedAt: now,
        });
        mutableVisits.unshift(visit);
        return visit;
      }
      // db-mode: insert y leer back. Photos quedan para un endpoint aparte.
      const inserted = await db
        .insertInto('visits')
        .values({
          cliente_id: input.clienteId,
          vendedor_id: input.vendedorId,
          interaction_type: input.interactionType,
          forma_contacto: input.formaContacto,
          owner_uid: input.ownerUid,
          created_by_uid: input.createdByUid,
          on_behalf_of: input.onBehalfOf,
          fecha: input.fecha,
          tienda: input.tienda,
          provincia: input.provincia,
          localidad: input.localidad,
          comentario: input.comentario,
          gps_status: input.gps?.status ?? null,
          gps_lat: input.gps?.lat ?? null,
          gps_lon: input.gps?.lon ?? null,
          gps_accuracy_m: input.gps?.accuracyM ?? null,
          gps_captured_at: input.gps?.capturedAt ?? null,
          gps_distance_m: input.gps?.distanceM ?? null,
          gps_ref_lat: input.gps?.refLat ?? null,
          gps_ref_lon: input.gps?.refLon ?? null,
          gps_ref_source: input.gps?.refSource ?? null,
          gps_error: input.gps?.error ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return rowToVisit(inserted);
    },

    // -------- Tasks --------

    async listTasks(rawQuery: unknown): Promise<ListTasksResult> {
      const query = TaskListQuerySchema.parse(rawQuery);
      if (!db) {
        const all = mutableTasks.filter((t) => {
          if (query.vendedorId !== undefined && t.vendedorId !== query.vendedorId) return false;
          if (query.state !== undefined && t.state !== query.state) return false;
          if (query.priority !== undefined && t.priority !== query.priority) return false;
          if (query.dueBefore !== undefined) {
            if (t.dueDate === null) return false;
            if (t.dueDate >= query.dueBefore) return false;
          }
          return true;
        });
        const page = all.slice(query.offset, query.offset + query.limit);
        return { data: page, total: all.length };
      }
      let qb = db.selectFrom('tasks').selectAll();
      let countQb = db.selectFrom('tasks').select((eb) => eb.fn.countAll<number>().as('n'));
      if (query.vendedorId !== undefined) {
        qb = qb.where('vendedor_id', '=', query.vendedorId);
        countQb = countQb.where('vendedor_id', '=', query.vendedorId);
      }
      if (query.state !== undefined) {
        qb = qb.where('state', '=', query.state);
        countQb = countQb.where('state', '=', query.state);
      }
      if (query.priority !== undefined) {
        qb = qb.where('priority', '=', query.priority);
        countQb = countQb.where('priority', '=', query.priority);
      }
      if (query.dueBefore !== undefined) {
        qb = qb.where('due_date', '<', query.dueBefore);
        countQb = countQb.where('due_date', '<', query.dueBefore);
      }
      const rows = await qb
        .orderBy('due_date', 'asc')
        .limit(query.limit)
        .offset(query.offset)
        .execute();
      const countRow = await countQb.executeTakeFirst();
      const total = Number(countRow?.n ?? 0);
      return { data: rows.map(rowToTask), total };
    },

    async getTaskById(id: string): Promise<Task | null> {
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) return null;
      if (!db) {
        return mutableTasks.find((t) => t.id === id) ?? null;
      }
      const row = await db
        .selectFrom('tasks')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      return row ? rowToTask(row) : null;
    },

    async createTask(rawInput: unknown): Promise<Task> {
      const input: TaskCreateInput = TaskCreateInputSchema.parse(rawInput);
      const now = new Date().toISOString();
      if (!db) {
        const task: Task = TaskSchema.parse({
          id: nextId('task'),
          vendedorId: input.vendedorId,
          clienteId: input.clienteId,
          visitId: input.visitId,
          title: input.title,
          notes: input.notes,
          state: input.state,
          priority: input.priority,
          dueDate: input.dueDate,
          completedAt: input.state === 'done' ? now : null,
          createdByUid: input.createdByUid,
          createdAt: now,
          updatedAt: now,
        });
        mutableTasks.unshift(task);
        return task;
      }
      const inserted = await db
        .insertInto('tasks')
        .values({
          vendedor_id: input.vendedorId,
          cliente_id: input.clienteId,
          visit_id: input.visitId,
          title: input.title,
          notes: input.notes,
          state: input.state,
          priority: input.priority,
          due_date: input.dueDate,
          completed_at: input.state === 'done' ? now : null,
          created_by_uid: input.createdByUid,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return rowToTask(inserted);
    },

    // -------- Agenda --------

    async getAgenda(rawQuery: unknown): Promise<AgendaResult> {
      const query: AgendaQuery = AgendaQuerySchema.parse(rawQuery);
      if (query.from > query.to) {
        return { data: [], rangeFrom: query.from, rangeTo: query.to };
      }
      // Agenda = union visits.fecha + tasks.dueDate (si existe) entre [from,to].
      // Fixture-mode:
      if (!db) {
        const visits = filterVisitsFixtures({
          vendedorId: query.vendedorId,
          fechaFrom: query.from,
          fechaTo: query.to,
          limit: 200,
          offset: 0,
        });
        const tasks = mutableTasks.filter((t) => {
          if (query.vendedorId !== undefined && t.vendedorId !== query.vendedorId) return false;
          if (t.dueDate === null) return false;
          if (t.dueDate < query.from || t.dueDate > query.to) return false;
          return true;
        });
        const items: AgendaItem[] = [
          ...visits.map<AgendaItem>((v) =>
            AgendaItemSchema.parse({
              kind: 'visit',
              id: v.id,
              vendedorId: v.vendedorId,
              clienteId: v.clienteId,
              fecha: v.fecha,
              title: v.tienda,
              state: v.interactionType,
              priority: null,
            }),
          ),
          ...tasks.map<AgendaItem>((t) =>
            AgendaItemSchema.parse({
              kind: 'task',
              id: t.id,
              vendedorId: t.vendedorId,
              clienteId: t.clienteId,
              fecha: t.dueDate,
              title: t.title,
              state: t.state,
              priority: t.priority,
            }),
          ),
        ].sort((a, b) => {
          const af = a.fecha ?? '';
          const bf = b.fecha ?? '';
          return af.localeCompare(bf);
        });
        return { data: items, rangeFrom: query.from, rangeTo: query.to };
      }
      // db-mode: 2 queries + merge/sort in-memory.
      let vq = db.selectFrom('visits').selectAll()
        .where('fecha', '>=', query.from)
        .where('fecha', '<=', query.to);
      if (query.vendedorId !== undefined) vq = vq.where('vendedor_id', '=', query.vendedorId);
      let tq = db.selectFrom('tasks').selectAll()
        .where('due_date', 'is not', null)
        .where('due_date', '>=', query.from)
        .where('due_date', '<=', query.to);
      if (query.vendedorId !== undefined) tq = tq.where('vendedor_id', '=', query.vendedorId);
      const [vRows, tRows] = await Promise.all([vq.execute(), tq.execute()]);
      const items: AgendaItem[] = [
        ...vRows.map((v) => AgendaItemSchema.parse({
          kind: 'visit',
          id: v.id,
          vendedorId: v.vendedor_id,
          clienteId: v.cliente_id,
          fecha: toDateString(v.fecha as unknown as Date | string),
          title: v.tienda,
          state: v.interaction_type,
          priority: null,
        })),
        ...tRows.map((t) => AgendaItemSchema.parse({
          kind: 'task',
          id: t.id,
          vendedorId: t.vendedor_id,
          clienteId: t.cliente_id,
          fecha: t.due_date ? toDateString(t.due_date as unknown as Date | string) : null,
          title: t.title,
          state: t.state,
          priority: t.priority,
        })),
      ].sort((a, b) => (a.fecha ?? '').localeCompare(b.fecha ?? ''));
      return { data: items, rangeFrom: query.from, rangeTo: query.to };
    },
  };
}

// ------------------------------------------------------------------
// row -> Zod mappers (db-mode)
// ------------------------------------------------------------------

function toIso(d: Date | string | null | undefined): string {
  if (d == null) return new Date().toISOString();
  return typeof d === 'string' ? d : d.toISOString();
}

function toIsoNullable(d: Date | string | null | undefined): string | null {
  if (d == null) return null;
  return typeof d === 'string' ? d : d.toISOString();
}

function toDateString(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function rowToVisit(row: {
  id: string;
  cliente_id: string;
  vendedor_id: string;
  interaction_type: 'visita' | 'contacto';
  forma_contacto: string | null;
  owner_uid: string;
  created_by_uid: string;
  on_behalf_of: boolean;
  fecha: Date | string;
  tienda: string;
  provincia: string | null;
  localidad: string | null;
  comentario: string | null;
  gps_status: 'ok' | 'denied' | 'skipped-quick' | 'error' | 'unavailable' | null;
  gps_lat: number | null;
  gps_lon: number | null;
  gps_accuracy_m: number | null;
  gps_captured_at: Date | string | null;
  gps_distance_m: number | null;
  gps_ref_lat: number | null;
  gps_ref_lon: number | null;
  gps_ref_source: string | null;
  gps_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}): Visit {
  const hasGps =
    row.gps_status !== null ||
    row.gps_lat !== null ||
    row.gps_lon !== null ||
    row.gps_accuracy_m !== null ||
    row.gps_captured_at !== null ||
    row.gps_distance_m !== null ||
    row.gps_ref_lat !== null ||
    row.gps_ref_lon !== null ||
    row.gps_ref_source !== null ||
    row.gps_error !== null;
  return VisitSchema.parse({
    id: row.id,
    clienteId: row.cliente_id,
    vendedorId: row.vendedor_id,
    interactionType: row.interaction_type,
    formaContacto: row.forma_contacto,
    ownerUid: row.owner_uid,
    createdByUid: row.created_by_uid,
    onBehalfOf: row.on_behalf_of,
    fecha: toDateString(row.fecha),
    tienda: row.tienda,
    provincia: row.provincia,
    localidad: row.localidad,
    comentario: row.comentario,
    gps: hasGps
      ? {
          status: row.gps_status,
          lat: row.gps_lat,
          lon: row.gps_lon,
          accuracyM: row.gps_accuracy_m,
          capturedAt: toIsoNullable(row.gps_captured_at),
          distanceM: row.gps_distance_m,
          refLat: row.gps_ref_lat,
          refLon: row.gps_ref_lon,
          refSource: row.gps_ref_source,
          error: row.gps_error,
        }
      : null,
    photos: [],
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

function rowToTask(row: {
  id: string;
  vendedor_id: string;
  cliente_id: string | null;
  visit_id: string | null;
  title: string;
  notes: string | null;
  state: 'pending' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'normal' | 'high';
  due_date: Date | string | null;
  completed_at: Date | string | null;
  created_by_uid: string;
  created_at: Date | string;
  updated_at: Date | string;
}): Task {
  return TaskSchema.parse({
    id: row.id,
    vendedorId: row.vendedor_id,
    clienteId: row.cliente_id,
    visitId: row.visit_id,
    title: row.title,
    notes: row.notes,
    state: row.state,
    priority: row.priority,
    dueDate: row.due_date ? toDateString(row.due_date) : null,
    completedAt: toIsoNullable(row.completed_at),
    createdByUid: row.created_by_uid,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

export type SeguimientoRepository = ReturnType<typeof createSeguimientoRepository>;
