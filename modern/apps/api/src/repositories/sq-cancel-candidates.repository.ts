import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { Database } from '@shimano/db';

/**
 * R24 P11.B — Repositorio de candidatos de `sq-cancel-worker`.
 *
 * Lee UNICAMENTE candidatos; no muta pedidos. El worker decide si encolar
 * en `sap_outbox` (via `SapOutboxRepository.enqueue`).
 *
 * Fuente legacy: `functions/core/sq-cancel-core.js::scanExpiredConfirmedSqs`.
 *
 * Filtros equivalentes al legacy:
 *   - pedidos.state = 'confirmed'
 *   - pedidos.doc_num IS NOT NULL
 *   - pedidos.confirmed_at IS NOT NULL
 *   - pedidos.closed_at IS NULL (NOTA: el schema actual no tiene closed_at;
 *     usamos state != 'invoiced' AND state != 'cancelled' implicito por el
 *     primer filtro)
 *   - Al menos una linea con estado='confirmed' Y qty_open > 0.
 *   - age_days > TTL_DAYS (comparacion estricta).
 *   - factura_referencias: LEFT JOIN; si hay fila por pedido_id ->
 *     potencialmente invoiced-> skip por defense-in-depth. El worker
 *     ignora este caso porque pedidos invoiced ya salen por state.
 *     (defense-in-depth: filtrar por `NOT EXISTS` por doc_type FA/FB/FC
 *     igualmente).
 *
 * Modo fixture: Map in-memory con shape minimal para tests.
 */

export interface SqCancelCandidate {
  readonly pedidoId: string;
  readonly vendedorId: string;
  readonly clienteId: string;
  readonly docNum: number;
  readonly confirmedAt: string;
  readonly ageDays: number;
  readonly openLines: ReadonlyArray<{
    readonly lineId: string;
    readonly sku: string;
    readonly qtyOpen: number;
    readonly precioUnitario: number;
  }>;
  readonly totalUnits: number;
  readonly totalArs: number;
  readonly hasFactura: boolean;
}

export interface SqCancelCandidatesRepoDeps {
  readonly db?: Kysely<Database>;
  /** Clock inyectable para tests. Default Date.now(). */
  readonly now?: () => Date;
}

export interface ListCandidatesOpts {
  readonly ttlDays?: number;
  readonly limit?: number;
}

interface FixturePedido {
  pedidoId: string;
  vendedorId: string;
  clienteId: string;
  state: string;
  docNum: number | null;
  confirmedAt: string | null;
  closed: boolean;
  lines: Array<{
    lineId: string;
    sku: string;
    cantidad: number;
    qtyOpen: number;
    precioUnitario: number;
    estado: string;
  }>;
  hasFactura: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function createSqCancelCandidatesRepository(
  deps: SqCancelCandidatesRepoDeps = {},
) {
  const { db } = deps;
  const now = () => (deps.now ? deps.now() : new Date());
  const fixture = new Map<string, FixturePedido>();

  function toCandidate(p: FixturePedido, atMs: number): SqCancelCandidate | null {
    if (!p.docNum) return null;
    if (!p.confirmedAt) return null;
    if (p.state !== 'confirmed') return null;
    if (p.closed) return null;
    const confirmedMs = new Date(p.confirmedAt).getTime();
    if (!Number.isFinite(confirmedMs)) return null;
    const ageDays = (atMs - confirmedMs) / DAY_MS;
    // El contrato legacy usa `<=` como "skip" => cancel requiere ageDays > TTL.
    // El caller hace el gate final con ttlDays.
    const openLines = p.lines
      .filter((l) => l.estado === 'confirmed' && l.qtyOpen > 0)
      .map((l) => ({
        lineId: l.lineId,
        sku: l.sku,
        qtyOpen: l.qtyOpen,
        precioUnitario: l.precioUnitario,
      }));
    if (openLines.length === 0) return null;
    const totalUnits = openLines.reduce((s, l) => s + l.qtyOpen, 0);
    const totalArs = Math.round(
      openLines.reduce((s, l) => s + l.qtyOpen * l.precioUnitario, 0),
    );
    return {
      pedidoId: p.pedidoId,
      vendedorId: p.vendedorId,
      clienteId: p.clienteId,
      docNum: p.docNum,
      confirmedAt: p.confirmedAt,
      ageDays: Math.floor(ageDays),
      openLines,
      totalUnits,
      totalArs,
      hasFactura: p.hasFactura,
    };
  }

  async function listExpiredCandidates(
    opts: ListCandidatesOpts = {},
  ): Promise<readonly SqCancelCandidate[]> {
    const ttlDays = opts.ttlDays ?? 15;
    const limit = opts.limit ?? 200;
    const atMs = now().getTime();

    if (!db) {
      const out: SqCancelCandidate[] = [];
      for (const p of fixture.values()) {
        const c = toCandidate(p, atMs);
        if (!c) continue;
        if (c.ageDays <= ttlDays) continue; // estricto >
        out.push(c);
        if (out.length >= limit) break;
      }
      // Orden determinista para tests: pedidoId asc.
      return out.sort((a, b) => a.pedidoId.localeCompare(b.pedidoId));
    }

    // Query real: pedidos confirmed con doc_num + lineas abiertas + age>TTL.
    const cutoff = new Date(atMs - ttlDays * DAY_MS).toISOString();
    const rows = await sql<{
      pedido_id: string;
      vendedor_id: string;
      cliente_id: string;
      doc_num: number;
      confirmed_at: Date;
      total_units: number;
      total_ars: number;
      has_factura: boolean;
    }>`
      SELECT
        p.id                             AS pedido_id,
        p.vendedor_id                    AS vendedor_id,
        p.cliente_id                     AS cliente_id,
        p.doc_num                        AS doc_num,
        p.confirmed_at                   AS confirmed_at,
        COALESCE(SUM(l.qty_open), 0)     AS total_units,
        COALESCE(SUM(l.qty_open * l.precio_unitario), 0) AS total_ars,
        EXISTS (
          SELECT 1 FROM factura_referencias fr
           WHERE fr.pedido_id = p.id
             AND fr.doc_type IN ('FA','FB','FC')
        )                                AS has_factura
        FROM pedidos p
        JOIN pedido_lineas l ON l.pedido_id = p.id
       WHERE p.state = 'confirmed'
         AND p.doc_num IS NOT NULL
         AND p.confirmed_at IS NOT NULL
         AND p.confirmed_at < ${cutoff}
         AND l.estado = 'confirmed'
         AND l.qty_open > 0
       GROUP BY p.id, p.vendedor_id, p.cliente_id, p.doc_num, p.confirmed_at
       ORDER BY p.confirmed_at ASC
       LIMIT ${limit}
    `.execute(db);

    const out: SqCancelCandidate[] = [];
    for (const r of rows.rows) {
      const confirmedAt = r.confirmed_at.toISOString();
      const ageDays = Math.floor((atMs - r.confirmed_at.getTime()) / DAY_MS);
      // Fetch de open_lines (shallow) para el log.
      const lineRows = await sql<{
        line_id: string;
        sku: string;
        qty_open: number;
        precio_unitario: number;
      }>`
        SELECT id AS line_id, sku, qty_open, precio_unitario
          FROM pedido_lineas
         WHERE pedido_id = ${r.pedido_id}
           AND estado = 'confirmed'
           AND qty_open > 0
         ORDER BY id ASC
      `.execute(db);
      out.push({
        pedidoId: r.pedido_id,
        vendedorId: r.vendedor_id,
        clienteId: r.cliente_id,
        docNum: Number(r.doc_num),
        confirmedAt,
        ageDays,
        openLines: lineRows.rows.map((l) => ({
          lineId: l.line_id,
          sku: l.sku,
          qtyOpen: Number(l.qty_open),
          precioUnitario: Number(l.precio_unitario),
        })),
        totalUnits: Number(r.total_units),
        totalArs: Math.round(Number(r.total_ars)),
        hasFactura: Boolean(r.has_factura),
      });
    }
    return out;
  }

  return {
    listExpiredCandidates,
    // ================================================================
    // Fixture helpers (tests only).
    // ================================================================
    _fixtureReset(): void {
      fixture.clear();
    },
    _fixtureSeed(p: {
      pedidoId: string;
      vendedorId: string;
      clienteId: string;
      state: string;
      docNum: number | null;
      confirmedAt: string | null;
      closed?: boolean;
      lines: Array<{
        lineId: string;
        sku: string;
        cantidad: number;
        qtyOpen: number;
        precioUnitario: number;
        estado: string;
      }>;
      hasFactura?: boolean;
    }): void {
      fixture.set(p.pedidoId, {
        pedidoId: p.pedidoId,
        vendedorId: p.vendedorId,
        clienteId: p.clienteId,
        state: p.state,
        docNum: p.docNum,
        confirmedAt: p.confirmedAt,
        closed: p.closed ?? false,
        lines: p.lines.map((l) => ({ ...l })),
        hasFactura: p.hasFactura ?? false,
      });
    },
  };
}

export type SqCancelCandidatesRepository = ReturnType<
  typeof createSqCancelCandidatesRepository
>;
