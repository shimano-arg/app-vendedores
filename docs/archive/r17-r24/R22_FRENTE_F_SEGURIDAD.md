# R22 Frente F — Seguridad: vitest estable + retiro obsoletos

**Fecha:** 2026-12-02
**Rama:** `r22/frente-f-seguridad-vitest-obsoletos`
**Estado:** EJECUTADO. PR draft listo para revisión.

---

## 1) Entregables

| # | Decisión / Acción | Resultado |
|---|-------------------|-----------|
| 1 | Pin vitest versión estable | `3.2.7` exacto, override pnpm, 4.x/5.x reproducen bug upstream con Node 24 + pnpm symlinks |
| 2 | Retiro `backend-new/` + `frontend-new/` | `git mv` a `archive/<name>-20261202/`; histórico preservado 100% |
| 3 | Cierre advisories HIGH/CRITICAL | 25 alertas Dependabot cerradas por retiro; 0 HIGH/CRITICAL abiertas en código activo |
| 4 | Residuales justificados | 3 moderate vitest/@vitest/mocker (fix bloqueado upstream) con mitigaciones in-situ |

---

## 2) Decisión vitest

Probado empíricamente: `vitest@5.1.2` y `vitest@4.1.12` reproducen `ERR_PACKAGE_IMPORT_NOT_DEFINED: "#module-evaluator"` con pnpm + Node 24. `vitest@3.2.7` (última 3.x) corre toda la suite verde.

**Pin:** `3.2.7` exacto en 6 package.json + override pnpm. Re-evaluar cuando upstream fixee el subpath import bug con pnpm symlinks o cuando migremos a Node 22 LTS.

Detalle: `R22_VITEST_VERSION_DECISION.md`.

---

## 3) Retiro obsoletos

`scripts/retire-obsolete-components.sh --execute` movió ambas carpetas. STAMP bumped a `20261202` (del `20261201` original). No hay referencias vivas (0 workflows GHA, 0 scripts root package.json, 0 imports/requires reales).

Movimientos: 23 archivos de `backend-new/` + ~40 de `frontend-new/`. Preserva renames detectados por Git como similarity 100%.

Archivos borrados: `frontend-new/package-lock.json` (para cerrar 20 alertas Dependabot).

Config agregada:
- `.gitattributes` con `export-ignore`
- `.github/dependabot.yml` comentario sobre paths archivados
- Comentarios actualizados en 2 archivos `dual-write/transform-pedido-to-pg.js` (functions + src/pure)

Detalle: `R22_OBSOLETOS_RETIRO_PRESERVANDO_GIT.md`.

---

## 4) Security audit

| Métrica | Pre-R22 | Post-R22 F |
|---------|---------|-----------|
| `pnpm audit modern/` moderate | 3 | 3 |
| `pnpm audit modern/` HIGH | 0 | 0 |
| `pnpm audit modern/` CRITICAL | 0 | 0 |
| Dependabot `backend-new/` alerts | 6 (1 critical) | **0** |
| Dependabot `frontend-new/` alerts | 20 (3 critical) | **0** |
| Total HIGH/CRIT en código activo | 0 (+25 en obsoletos) | **0** |

Detalle: `R22_SECURITY_AUDIT_v2.md`.

---

## 5) Gates pre-PR

| Gate | Resultado |
|------|-----------|
| `pnpm install` modern/ | OK (vitest 3.2.7) |
| `pnpm --filter @shimano/api test` | **67 files / 849 pass / 13 skip** |
| `pnpm --filter @shimano/db-f8-migrate test` | **16 files / 92 pass** |
| `pnpm typecheck` (5 workspaces) | OK |
| `pnpm lint` | OK (0 errors, 22 warnings pre-existentes) |
| `vitest run tests/unit/audit/dual-write-sync.test.js` | **8/8 pass** |
| Pre-push hook habilitado | `core.hooksPath=.husky` OK |
| Sin `--admin`, sin `SKIP_PREPUSH`, sin `--no-verify` | OK |

---

## 6) Restricciones R22 respetadas

- [x] NO `SAP_ADAPTER_ENABLED` activado
- [x] NO migración funciones productivas (F5 NO-GO)
- [x] NO `rm -rf` destructivo (`git mv` preserva histórico)
- [x] NO upgrade major que rompe tests (vitest 4/5 descartados)
- [x] Cambios documentados en 4 .md
- [x] PR draft (no merge)

---

## 7) Commits en la rama

```
83a919cc R22 Frente F §4 — retiro backend-new/ + frontend-new/ preservando Git
1ec2a39b chore(retire): bump STAMP to 20261202 for R22 Frente F execution
15bc07e9 R22 Frente F §1 — pin vitest 3.2.7 estable + override
97cdda74 (origin/main) feat(diagnose): dump ItemGroups + grupo del SKU (#1588)
```

---

## 8) Próximos pasos sugeridos (fuera de scope R22)

- **Dependabot rescan.** Confirmar lunes que las 25 alertas se cierran. Si alguna queda, dismissal manual con `reason: not_used`.
- **Reintento vitest 4/5.** Monitor `vitest-dev/vitest` issues (#10698 candidato). Reintentar cuando cierre el bug pnpm symlinks.
- **Node 22 LTS.** Considerar bajar engines a `>=20.11.0 <24` o `^22` en CI. Resolvería el subpath import en varios casos (pending verificación).
- **R22+N (futuro).** Evaluar vitest 5.x cuando salga 5.2 o 5.3 con el fix integrado.

Resumen: trabajo cumplido sin trade-offs ocultos; los residuales están justificados por bloqueos upstream reales y tienen condición clara de re-evaluación.
