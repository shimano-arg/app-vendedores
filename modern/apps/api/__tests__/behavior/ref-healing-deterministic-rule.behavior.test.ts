import { describe, it, expect } from 'vitest';
import {
  heal,
  buildReviewEntry,
  type RefHealingIssueDeterministic,
} from '../../src/rules/ref-healing-deterministic';

/**
 * R19 Frente B §8.c — Ref-healing APPEND-ONLY rule.
 *
 * Invariantes:
 *   - Deteccion pura, NO muta data original.
 *   - autoApply default false -> todos los issues van a review queue.
 *   - renamed_sku_1to1 con alias firmado + autoApply=true -> event.
 */

function issue(kind: 'missing_sku' | 'renamed_sku_1to1' | 'ambiguous', overrides: Partial<RefHealingIssueDeterministic> = {}): RefHealingIssueDeterministic {
  return {
    table: 'pedido_lineas',
    rowId: 'l1',
    sku: 'SKU-X',
    kind,
    suggestedSku: kind === 'renamed_sku_1to1' ? 'SKU-NEW' : null,
    details: {},
    ...overrides,
  };
}

describe('ref-healing-deterministic rule (R19 §8.c)', () => {
  it('default: todos los issues van a review queue, 0 events', () => {
    const issues = [issue('missing_sku'), issue('renamed_sku_1to1'), issue('ambiguous')];
    const r = heal(issues);
    expect(r.reviewQueued).toBe(3);
    expect(r.applyRequested).toBe(0);
    expect(r.events.length).toBe(0);
  });

  it('autoApply=true SIN signedAliases: renamed queda en review (no firma)', () => {
    const r = heal([issue('renamed_sku_1to1')], { autoApplyEnabled: true });
    expect(r.applyRequested).toBe(0);
    expect(r.reviewQueued).toBe(1);
  });

  it('autoApply=true + alias firmado match -> apply_requested event', () => {
    const r = heal([issue('renamed_sku_1to1')], {
      autoApplyEnabled: true,
      signedAliases: [
        { fromSku: 'SKU-X', toSku: 'SKU-NEW', docSha256: 'abc123' },
      ],
    });
    expect(r.applyRequested).toBe(1);
    expect(r.events.length).toBe(1);
    expect(r.events[0]!.type).toBe('ref_healing_apply_requested');
    expect(r.events[0]!.aliasDocSha256).toBe('abc123');
  });

  it('autoApply=true + alias NO matchea (diferente toSku) -> review', () => {
    const r = heal([issue('renamed_sku_1to1')], {
      autoApplyEnabled: true,
      signedAliases: [
        { fromSku: 'SKU-X', toSku: 'SKU-OTHER', docSha256: 'abc123' },
      ],
    });
    expect(r.applyRequested).toBe(0);
    expect(r.reviewQueued).toBe(1);
  });

  it('missing_sku NUNCA se auto-aplica (aunque autoApply=true)', () => {
    const r = heal([issue('missing_sku')], { autoApplyEnabled: true });
    expect(r.applyRequested).toBe(0);
    expect(r.reviewQueued).toBe(1);
  });

  it('ambiguous NUNCA se auto-aplica y se marca skip', () => {
    const r = heal([issue('ambiguous')], { autoApplyEnabled: true });
    expect(r.applyRequested).toBe(0);
    expect(r.reviewQueued).toBe(1);
    expect(r.skipped).toBe(1);
  });

  it('buildReviewEntry crea entrada con status pending_review + reason', () => {
    const entry = buildReviewEntry(issue('missing_sku'));
    expect(entry.status).toBe('pending_review');
    expect(entry.entryId).toMatch(/^rh-/);
    expect(entry.reason).toContain('no existe');
  });

  it('buildReviewEntry reason diferente por kind', () => {
    expect(buildReviewEntry(issue('missing_sku')).reason).toContain('no existe');
    expect(buildReviewEntry(issue('renamed_sku_1to1')).reason).toContain('alias');
    expect(buildReviewEntry(issue('ambiguous')).reason).toContain('multiples');
  });

  it('heal NO muta la lista de issues input', () => {
    const issues = [issue('renamed_sku_1to1')];
    const before = JSON.parse(JSON.stringify(issues));
    heal(issues, {
      autoApplyEnabled: true,
      signedAliases: [{ fromSku: 'SKU-X', toSku: 'SKU-NEW', docSha256: 'z' }],
    });
    expect(issues).toEqual(before);
  });

  it('batch mixto: solo renamed firmado emite event, rest review', () => {
    const r = heal(
      [issue('missing_sku'), issue('renamed_sku_1to1'), issue('ambiguous')],
      {
        autoApplyEnabled: true,
        signedAliases: [
          { fromSku: 'SKU-X', toSku: 'SKU-NEW', docSha256: 'sha' },
        ],
      },
    );
    expect(r.applyRequested).toBe(1);
    expect(r.reviewQueued).toBe(2);
    expect(r.events.length).toBe(1);
  });
});
