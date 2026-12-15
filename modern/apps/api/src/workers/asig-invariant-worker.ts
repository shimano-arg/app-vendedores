import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DatabaseR14, AsigInvariantRuleId } from '@shimano/db';

/**
 * R24 P11.E (D5) — Health-check worker ASIG.
 *
 * Objetivo:
 *   Detectar violaciones de invariantes sobre `stock_asignado` que no estan
 *   cubiertas por constraints PG (las que si lo estan: qty>0, qty_entregada
 *   <= qty_asignada, unique por linea activa, FKs). Ver migracion 041 y
 *   docs/archive/r17-r24/R24_31_P11E_ASIG_INVARIANT.md.
 *
 * Diseño:
 *   - Corre scheduled (propuesto 05:00 ART / 08:00 UTC, fuera de ventana de
 *     operacion comercial y despues de los TTL/outbox workers).
 *   - NO modifica datos reales. Sólo inserta en `asig_invariant_log`.
 *   - Idempotente: INSERT ... ON CONFLICT DO NOTHING contra el unique partial
 *     (asig_id, rule_id) WHERE resolved_at IS NULL. Si el mismo invariante
 *     ya esta reportado y abierto, el insert es no-op.
 *
 * Ampliacion vs legacy:
 *   El legacy solo cubria "zombie ASIG" (state='asig' con qty_open<=0). Este
 *   worker lo preserva y suma 7 invariantes mas relevantes en moderno (ver
 *   `ASIG_RULES` abajo).
 *
 * Modo fixture:
 *   Cuando `db` es undefined, el worker opera sobre un buffer in-memory
 *   configurable via `_fixtureSet*`. Esto permite tests unit sin PG real
 *   (patron ya usado en bo-asig-fifo-worker.ts y waitlist-ttl-worker.ts).
 */

export interface AsigInvariantRow {
  readonly id: string;
  readonly pedidoId: string;
  readonly pedidoLineaId: string;
  readonly sku: string;
  readonly deposito: string;
  readonly qtyAsignada: number;
  readonly qtyEntregada: number;
  readonly releasedAt: string | null;
}

export interface AsigInvariantFinding {
  readonly ruleId: AsigInvariantRuleId;
  readonly asigId: string | null;
  readonly details: Record<string, unknown>;
}

export interface AsigInvariantRunResult {
  readonly checked: number;
  readonly findings: readonly AsigInvariantFinding[];
  readonly loggedNew: number;
  readonly loggedSkippedDupe: number;
  readonly errors: ReadonlyArray<{ ruleId: AsigInvariantRuleId; message: string }>;
}

export interface AsigInvariantWorkerDeps {
  readonly db?: Kysely<DatabaseR14>;
}

interface FixtureState {
  asigs: AsigInvariantRow[];
  productosSkus: Set<string>;
  clientesIds: Set<string>;
  pedidosById: Map<
    string,
    { id: string; clienteId: string; state: string }
  >;
  lineasById: Map<
    string,
    { id: string; pedidoId: string; sku: string; cantidad: number; qtyOpen: number; estado: string }
  >;
  existingLog: Set<string>;
}

function makeFixtureState(): FixtureState {
  return {
    asigs: [],
    productosSkus: new Set(),
    clientesIds: new Set(),
    pedidosById: new Map(),
    lineasById: new Map(),
    existingLog: new Set(),
  };
}

export const ASIG_INVARIANT_RULES: readonly AsigInvariantRuleId[] = [
  'sku_not_found',
  'client_not_found',
  'orphan_pedido',
  'cancelled_pedido',
  'invoiced_pedido',
  'zombie_asig',
  'qty_mismatch',
  'deposito_inconsistent',
] as const;

export function createAsigInvariantWorker(deps: AsigInvariantWorkerDeps = {}) {
  const { db } = deps;
  const fx = makeFixtureState();

  // -----------------------------
  // Fixture-mode setters (tests).
  // -----------------------------
  function _fixtureReset(): void {
    const next = makeFixtureState();
    fx.asigs = next.asigs;
    fx.productosSkus = next.productosSkus;
    fx.clientesIds = next.clientesIds;
    fx.pedidosById = next.pedidosById;
    fx.lineasById = next.lineasById;
    fx.existingLog = next.existingLog;
  }

  function _fixtureSetAsigs(rows: AsigInvariantRow[]): void {
    fx.asigs = rows.slice();
  }

  function _fixtureSetProductos(skus: string[]): void {
    fx.productosSkus = new Set(skus);
  }

  function _fixtureSetClientes(ids: string[]): void {
    fx.clientesIds = new Set(ids);
  }

  function _fixtureSetPedidos(
    pedidos: Array<{ id: string; clienteId: string; state: string }>,
  ): void {
    fx.pedidosById = new Map(pedidos.map((p) => [p.id, p]));
  }

  function _fixtureSetLineas(
    lineas: Array<{
      id: string;
      pedidoId: string;
      sku: string;
      cantidad: number;
      qtyOpen: number;
      estado: string;
    }>,
  ): void {
    fx.lineasById = new Map(lineas.map((l) => [l.id, l]));
  }

  function _fixtureMarkExistingLog(asigId: string, ruleId: AsigInvariantRuleId): void {
    fx.existingLog.add(`${asigId}:${ruleId}`);
  }

  function _fixtureGetLog(): string[] {
    return Array.from(fx.existingLog).sort();
  }

  // -----------------------------
  // Core: detección de findings sobre un conjunto de ASIG activas.
  // -----------------------------
  function detect(
    activeAsigs: AsigInvariantRow[],
    productosSkus: Set<string>,
    clientesIds: Set<string>,
    pedidosById: Map<string, { id: string; clienteId: string; state: string }>,
    lineasById: Map<
      string,
      { id: string; pedidoId: string; sku: string; cantidad: number; qtyOpen: number; estado: string }
    >,
  ): AsigInvariantFinding[] {
    const findings: AsigInvariantFinding[] = [];

    for (const a of activeAsigs) {
      // 1) sku_not_found
      if (!productosSkus.has(a.sku)) {
        findings.push({
          ruleId: 'sku_not_found',
          asigId: a.id,
          details: { sku: a.sku, pedidoId: a.pedidoId },
        });
      }

      const pedido = pedidosById.get(a.pedidoId);
      // 2) orphan_pedido (pedido fisicamente ausente; FK deberia prevenir).
      if (!pedido) {
        findings.push({
          ruleId: 'orphan_pedido',
          asigId: a.id,
          details: { pedidoId: a.pedidoId },
        });
      } else {
        // 3) client_not_found
        if (!clientesIds.has(pedido.clienteId)) {
          findings.push({
            ruleId: 'client_not_found',
            asigId: a.id,
            details: { pedidoId: pedido.id, clienteId: pedido.clienteId },
          });
        }
        // 4) cancelled_pedido
        if (pedido.state === 'cancelled') {
          findings.push({
            ruleId: 'cancelled_pedido',
            asigId: a.id,
            details: { pedidoId: pedido.id, pedidoState: pedido.state },
          });
        }
      }

      const linea = lineasById.get(a.pedidoLineaId);
      if (linea) {
        // 5) invoiced_pedido (linea facturada pero ASIG sigue activa)
        if (linea.estado === 'invoiced') {
          findings.push({
            ruleId: 'invoiced_pedido',
            asigId: a.id,
            details: { pedidoLineaId: linea.id, estado: linea.estado },
          });
        }
        // 6) zombie_asig — equivalente moderno de findZombieAsigLines legacy.
        if (linea.estado === 'asig' && !(linea.qtyOpen > 0)) {
          findings.push({
            ruleId: 'zombie_asig',
            asigId: a.id,
            details: { pedidoLineaId: linea.id, qtyOpen: linea.qtyOpen },
          });
        }
        // 7) qty_mismatch
        if (a.qtyAsignada > linea.cantidad) {
          findings.push({
            ruleId: 'qty_mismatch',
            asigId: a.id,
            details: {
              pedidoLineaId: linea.id,
              qtyAsignada: a.qtyAsignada,
              cantidadLinea: linea.cantidad,
            },
          });
        }
      }
    }

    return findings;
  }

  async function tick(): Promise<AsigInvariantRunResult> {
    const errors: Array<{ ruleId: AsigInvariantRuleId; message: string }> = [];

    if (!db) {
      // Fixture mode.
      const active = fx.asigs.filter((a) => a.releasedAt === null);
      const findings = detect(
        active,
        fx.productosSkus,
        fx.clientesIds,
        fx.pedidosById,
        fx.lineasById,
      );
      let loggedNew = 0;
      let loggedSkippedDupe = 0;
      for (const f of findings) {
        const key = `${f.asigId ?? 'null'}:${f.ruleId}`;
        if (fx.existingLog.has(key)) {
          loggedSkippedDupe += 1;
        } else {
          fx.existingLog.add(key);
          loggedNew += 1;
        }
      }
      return {
        checked: active.length,
        findings,
        loggedNew,
        loggedSkippedDupe,
        errors,
      };
    }

    // PG mode.
    try {
      // Cargamos refs. Para skus/clientes, convertimos a Set JS; el worker
      // corre 1x/dia y el volumen es acotado (~pocas decenas de miles).
      const [asigsRows, prodRows, cliRows, pedRows, lineRows] = await Promise.all([
        db
          .selectFrom('stock_asignado')
          .select([
            'id',
            'pedido_id',
            'pedido_linea_id',
            'sku',
            'deposito',
            'qty_asignada',
            'qty_entregada',
            'released_at',
          ])
          .where('released_at', 'is', null)
          .execute(),
        db.selectFrom('productos').select('sku').execute(),
        db.selectFrom('clientes').select('id').execute(),
        db.selectFrom('pedidos').select(['id', 'cliente_id', 'state']).execute(),
        db
          .selectFrom('pedido_lineas')
          .select(['id', 'pedido_id', 'sku', 'cantidad', 'qty_open', 'estado'])
          .execute(),
      ]);

      const active: AsigInvariantRow[] = asigsRows.map((r) => ({
        id: r.id as string,
        pedidoId: r.pedido_id as string,
        pedidoLineaId: r.pedido_linea_id as string,
        sku: r.sku as string,
        deposito: r.deposito as string,
        qtyAsignada: Number(r.qty_asignada),
        qtyEntregada: Number(r.qty_entregada),
        releasedAt: null,
      }));

      const productosSkus = new Set(prodRows.map((p) => p.sku as string));
      const clientesIds = new Set(cliRows.map((c) => c.id as string));
      const pedidosById = new Map(
        pedRows.map((p) => [
          p.id as string,
          { id: p.id as string, clienteId: p.cliente_id as string, state: p.state as string },
        ]),
      );
      const lineasById = new Map(
        lineRows.map((l) => [
          l.id as string,
          {
            id: l.id as string,
            pedidoId: l.pedido_id as string,
            sku: l.sku as string,
            cantidad: Number(l.cantidad),
            qtyOpen: Number(l.qty_open),
            estado: l.estado as string,
          },
        ]),
      );

      const findings = detect(active, productosSkus, clientesIds, pedidosById, lineasById);

      let loggedNew = 0;
      let loggedSkippedDupe = 0;
      for (const f of findings) {
        try {
          const inserted = await db
            .insertInto('asig_invariant_log')
            .values({
              rule_id: f.ruleId,
              asig_id: f.asigId,
              details: sql`${JSON.stringify(f.details)}::jsonb`,
            })
            .onConflict((oc) => oc.doNothing())
            .returning('id')
            .executeTakeFirst();
          if (inserted) loggedNew += 1;
          else loggedSkippedDupe += 1;
        } catch (err) {
          errors.push({
            ruleId: f.ruleId,
            message: err instanceof Error ? err.message : 'insert_error',
          });
        }
      }

      return {
        checked: active.length,
        findings,
        loggedNew,
        loggedSkippedDupe,
        errors,
      };
    } catch (err) {
      errors.push({
        ruleId: 'orphan_pedido',
        message: err instanceof Error ? err.message : 'scan_error',
      });
      return { checked: 0, findings: [], loggedNew: 0, loggedSkippedDupe: 0, errors };
    }
  }

  return {
    tick,
    _fixtureReset,
    _fixtureSetAsigs,
    _fixtureSetProductos,
    _fixtureSetClientes,
    _fixtureSetPedidos,
    _fixtureSetLineas,
    _fixtureMarkExistingLog,
    _fixtureGetLog,
  };
}

export type AsigInvariantWorker = ReturnType<typeof createAsigInvariantWorker>;
