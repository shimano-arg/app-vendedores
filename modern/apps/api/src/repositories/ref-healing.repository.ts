import type { Kysely } from 'kysely';
import type { DatabaseR14 } from '@shimano/db';
import { createQuarantineRepository, type QuarantineRepository } from './migration-quarantine.repository.js';

/**
 * R18 Frente C §10.4 — Ref-healing (DETECCION + QUARANTINE).
 *
 * Reglas invariantes:
 *   1. NO limpieza destructiva automatica.
 *   2. Detectar refs invalidas en:
 *        - pedido_lineas.sku  (SKU borrado o renombrado)
 *        - backorder_items.sku
 *        - stock_asignado.sku / stock_asignado.pedido_linea_id
 *   3. Reparacion determinista SOLO si mapping 1:1 confirmado
 *      (alias documentado en `productos.alias_from_sku`).
 *   4. Casos ambiguos -> `migration_quarantine` con
 *      reason_code='ref_healing_ambiguous'.
 *
 * Esto NO modifica stock. Solo:
 *   a) escanea tablas,
 *   b) reporta refs invalidas,
 *   c) opcionalmente mueve a quarantine (nunca borra).
 */

export interface RefHealingDeps {
  readonly db?: Kysely<DatabaseR14>;
  readonly quarantineRepo?: QuarantineRepository;
}

export interface RefHealingIssue {
  readonly table: string;
  readonly rowId: string;
  readonly sku: string;
  readonly kind: 'missing_sku' | 'renamed_sku_1to1' | 'ambiguous';
  readonly suggestedSku?: string;
  readonly details: Record<string, unknown>;
}

export interface RefHealingScanResult {
  readonly issues: ReadonlyArray<RefHealingIssue>;
  readonly scanned: number;
}

export interface RefHealingHealResult {
  readonly fixed: number;
  readonly quarantined: number;
  readonly skipped: number;
}

/**
 * Fixture helpers: en modo sin DB usamos un seed interno de "SKUs validos"
 * + "alias 1:1 docum.". Esto permite testear decision tree.
 */
interface FixtureState {
  validSkus: Set<string>;
  // alias_from_sku -> alias_to_sku (1:1)
  aliases: Map<string, string>;
  // pedido_lineas-like rows
  pedidoLineas: Array<{ id: string; sku: string; pedidoId: string }>;
  backorderItems: Array<{ id: string; sku: string; pedidoId: string }>;
}

export function createRefHealingRepository(deps: RefHealingDeps = {}) {
  const { db } = deps;
  // `migration_quarantine` vive en `Database` base. El cast es seguro porque
  // la conexion PG es la misma; `DatabaseR14` extiende `Database`.
  const quarantineRepo =
    deps.quarantineRepo ?? createQuarantineRepository(db ? { db: db as unknown as never } : {});
  const fixture: FixtureState = {
    validSkus: new Set<string>(),
    aliases: new Map<string, string>(),
    pedidoLineas: [],
    backorderItems: [],
  };

  async function scan(): Promise<RefHealingScanResult> {
    if (!db) {
      const issues: RefHealingIssue[] = [];
      let scanned = 0;
      for (const l of fixture.pedidoLineas) {
        scanned += 1;
        issues.push(...classifySku('pedido_lineas', l.id, l.sku, { pedidoId: l.pedidoId }));
      }
      for (const b of fixture.backorderItems) {
        scanned += 1;
        issues.push(...classifySku('backorder_items', b.id, b.sku, { pedidoId: b.pedidoId }));
      }
      return { issues, scanned };
    }
    // DB-mode: anti-join contra productos.
    const issues: RefHealingIssue[] = [];
    const missingLineas = await db
      .selectFrom('pedido_lineas as pl')
      .leftJoin('productos as pr', 'pr.sku', 'pl.sku')
      .select(['pl.id as id', 'pl.sku as sku', 'pl.pedido_id as pedido_id'])
      .where('pr.sku', 'is', null)
      .execute();
    for (const r of missingLineas) {
      issues.push({
        table: 'pedido_lineas',
        rowId: r.id,
        sku: r.sku,
        kind: 'missing_sku',
        details: { pedidoId: r.pedido_id },
      });
    }
    const missingBos = await db
      .selectFrom('backorder_items as b')
      .leftJoin('productos as pr', 'pr.sku', 'b.sku')
      .select(['b.id as id', 'b.sku as sku', 'b.pedido_id as pedido_id'])
      .where('pr.sku', 'is', null)
      .execute();
    for (const r of missingBos) {
      issues.push({
        table: 'backorder_items',
        rowId: r.id,
        sku: r.sku,
        kind: 'missing_sku',
        details: { pedidoId: r.pedido_id },
      });
    }
    const scanned = missingLineas.length + missingBos.length;
    return { issues, scanned };
  }

  function classifySku(
    table: string,
    rowId: string,
    sku: string,
    extra: Record<string, unknown>,
  ): RefHealingIssue[] {
    if (fixture.validSkus.has(sku)) return [];
    const alias = fixture.aliases.get(sku);
    if (alias && fixture.validSkus.has(alias)) {
      return [
        {
          table,
          rowId,
          sku,
          kind: 'renamed_sku_1to1',
          suggestedSku: alias,
          details: { ...extra, suggestedSku: alias },
        },
      ];
    }
    return [
      {
        table,
        rowId,
        sku,
        kind: 'missing_sku',
        details: extra,
      },
    ];
  }

  /**
   * Procesa los issues:
   *   - renamed_sku_1to1 -> intento de reparacion (si `apply=true`).
   *     NUNCA modifica stock. Solo re-apunta la ref de la fila.
   *   - missing_sku o ambiguous -> cuarentena con reason_code adecuado.
   *     NO borra la fila original. Deja una copia en quarantine.
   */
  async function heal(opts: {
    issues: ReadonlyArray<RefHealingIssue>;
    apply?: boolean;
  }): Promise<RefHealingHealResult> {
    const apply = opts.apply === true;
    let fixed = 0;
    let quarantined = 0;
    let skipped = 0;
    for (const issue of opts.issues) {
      if (issue.kind === 'renamed_sku_1to1' && issue.suggestedSku && apply) {
        // Reparacion 1:1 determinista. Fixture-only por ahora
        // (requiere alias confirmado doc.). En DB-mode queda skipped
        // pending decision explicita de scope.
        if (!db) {
          if (issue.table === 'pedido_lineas') {
            const line = fixture.pedidoLineas.find((l) => l.id === issue.rowId);
            if (line) {
              line.sku = issue.suggestedSku;
              fixed += 1;
              continue;
            }
          } else if (issue.table === 'backorder_items') {
            const b = fixture.backorderItems.find((x) => x.id === issue.rowId);
            if (b) {
              b.sku = issue.suggestedSku;
              fixed += 1;
              continue;
            }
          }
        } else {
          // DB-mode conservador: documentamos pero no aplicamos
          // hasta decision (R18 restriction: "no limpieza destructiva").
          skipped += 1;
          continue;
        }
      }
      // Default: cuarentena.
      const reason =
        issue.kind === 'missing_sku'
          ? 'ref_healing_missing_sku'
          : issue.kind === 'renamed_sku_1to1'
            ? 'ref_healing_renamed_sku'
            : 'ref_healing_ambiguous';
      await quarantineRepo.quarantine({
        sourceTable: issue.table,
        sourceRowId: issue.rowId,
        reasonCode: reason,
        details: {
          sku: issue.sku,
          suggestedSku: issue.suggestedSku ?? null,
          ...issue.details,
          applied: false,
        },
      });
      quarantined += 1;
    }
    return { fixed, quarantined, skipped };
  }

  return {
    scan,
    heal,
    // Fixture helpers para tests.
    _fixtureAddValidSku(sku: string): void {
      fixture.validSkus.add(sku);
    },
    _fixtureAddAlias(from: string, to: string): void {
      fixture.aliases.set(from, to);
    },
    _fixtureAddLinea(linea: { id: string; sku: string; pedidoId: string }): void {
      fixture.pedidoLineas.push({ ...linea });
    },
    _fixtureAddBackorder(bo: { id: string; sku: string; pedidoId: string }): void {
      fixture.backorderItems.push({ ...bo });
    },
    _fixtureReset(): void {
      fixture.validSkus.clear();
      fixture.aliases.clear();
      fixture.pedidoLineas = [];
      fixture.backorderItems = [];
    },
  };
}

export type RefHealingRepository = ReturnType<typeof createRefHealingRepository>;
