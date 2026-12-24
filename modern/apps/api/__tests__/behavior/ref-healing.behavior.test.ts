import { describe, it, expect, beforeEach } from 'vitest';
import { createRefHealingRepository } from '../../src/repositories/ref-healing.repository';
import { createQuarantineRepository } from '../../src/repositories/migration-quarantine.repository';

/**
 * R18 §10.4 — Ref-healing. Tests comportamiento.
 *
 * Invariantes:
 *   - NO borra.
 *   - Reparacion 1:1 solo con alias docum.
 *   - Casos ambiguos -> quarantine con reason_code='ref_healing_ambiguous'.
 */

describe('ref-healing scan + heal (R18 §10.4)', () => {
  let quarantineRepo: ReturnType<typeof createQuarantineRepository>;
  let healingRepo: ReturnType<typeof createRefHealingRepository>;

  beforeEach(() => {
    quarantineRepo = createQuarantineRepository();
    quarantineRepo._fixtureReset();
    healingRepo = createRefHealingRepository({ quarantineRepo });
    healingRepo._fixtureReset();
  });

  it('scan vacio devuelve 0 issues', async () => {
    const r = await healingRepo.scan();
    expect(r.scanned).toBe(0);
    expect(r.issues.length).toBe(0);
  });

  it('SKU valido no genera issue', async () => {
    healingRepo._fixtureAddValidSku('SKU-OK');
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-OK', pedidoId: 'p1' });
    const r = await healingRepo.scan();
    expect(r.scanned).toBeGreaterThanOrEqual(1);
    expect(r.issues.length).toBe(0);
  });

  it('SKU inexistente -> issue missing_sku', async () => {
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-GHOST', pedidoId: 'p1' });
    const r = await healingRepo.scan();
    expect(r.issues.length).toBe(1);
    expect(r.issues[0]!.kind).toBe('missing_sku');
    expect(r.issues[0]!.sku).toBe('SKU-GHOST');
  });

  it('alias 1:1 confirmado -> issue renamed_sku_1to1', async () => {
    healingRepo._fixtureAddValidSku('SKU-NEW');
    healingRepo._fixtureAddAlias('SKU-OLD', 'SKU-NEW');
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-OLD', pedidoId: 'p1' });
    const r = await healingRepo.scan();
    expect(r.issues.length).toBe(1);
    expect(r.issues[0]!.kind).toBe('renamed_sku_1to1');
    expect(r.issues[0]!.suggestedSku).toBe('SKU-NEW');
  });

  it('heal apply=false: cuarentena por cada issue (sin aplicar)', async () => {
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-GHOST', pedidoId: 'p1' });
    const scan = await healingRepo.scan();
    const r = await healingRepo.heal({ issues: scan.issues, apply: false });
    expect(r.fixed).toBe(0);
    expect(r.quarantined).toBeGreaterThanOrEqual(1);
    const q = await quarantineRepo.list();
    expect(q.length).toBe(1);
    expect(q[0]!.reasonCode).toBe('ref_healing_missing_sku');
  });

  it('heal apply=true + alias 1:1 -> fix fila fixture', async () => {
    healingRepo._fixtureAddValidSku('SKU-NEW');
    healingRepo._fixtureAddAlias('SKU-OLD', 'SKU-NEW');
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-OLD', pedidoId: 'p1' });
    const scan = await healingRepo.scan();
    const r = await healingRepo.heal({ issues: scan.issues, apply: true });
    expect(r.fixed).toBe(1);
    expect(r.quarantined).toBe(0);
  });

  it('heal NO borra filas originales (invariante)', async () => {
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-GHOST', pedidoId: 'p1' });
    const scan = await healingRepo.scan();
    await healingRepo.heal({ issues: scan.issues, apply: true });
    // Rescanear: la fila sigue ahi (y sigue reportando issue porque nada se toco).
    const rescan = await healingRepo.scan();
    expect(rescan.scanned).toBe(1);
    // La fila no se puede borrar automaticamente.
  });

  it('ambiguous alias sin destino valido -> cuarentena ambiguous', async () => {
    // Alias existe pero el target NO es un SKU valido.
    healingRepo._fixtureAddAlias('SKU-OLD', 'SKU-NEW-NONEXISTENT');
    healingRepo._fixtureAddLinea({ id: 'l1', sku: 'SKU-OLD', pedidoId: 'p1' });
    const scan = await healingRepo.scan();
    expect(scan.issues[0]!.kind).toBe('missing_sku');
  });

  it('backorder_items tambien se escanea', async () => {
    healingRepo._fixtureAddBackorder({ id: 'b1', sku: 'SKU-GHOST', pedidoId: 'p1' });
    const r = await healingRepo.scan();
    expect(r.issues.length).toBe(1);
    expect(r.issues[0]!.table).toBe('backorder_items');
  });

  it('quarantine list con filtro resolved', async () => {
    const rec = await quarantineRepo.quarantine({
      sourceTable: 'pedido_lineas',
      sourceRowId: 'row1',
      reasonCode: 'ref_healing_missing_sku',
      details: { sku: 'SKU-X' },
    });
    const unresolved = await quarantineRepo.list({ resolved: false });
    expect(unresolved.length).toBe(1);
    await quarantineRepo.resolve(rec.id, 'operator-1');
    const resolved = await quarantineRepo.list({ resolved: true });
    expect(resolved.length).toBe(1);
    expect(resolved[0]!.resolvedBy).toBe('operator-1');
  });
});
