# R20 Frente F — F4 + G9 + G8 + H1-H5 + Vulns

**Fecha:** 2026-12-01 · **Rama:** `r20/frente-f-f4-vulns` · **Base:** `origin/main@904278ab`

## Gates

| Gate | Estado | Evidencia |
|------|--------|-----------|
| G8 XLSX OpenXML real | **PASS** | 62 test files · 741 tests · magic `PK\x03\x04` |
| G9 staging CF | **PREFLIGHT BLOQUEADO** | PF-4 (no alias `staging` en `.firebaserc`) + PF-10 (sin OK ventana) |
| H1-H5 Firebase | DOCUMENTADO | `R20_ACCIONES_HUMANAS_H1_H5_FIREBASE.md` |
| H1-H5 GitHub | DOCUMENTADO | `R20_ACCIONES_HUMANAS_H1_H5_GITHUB.md` |
| Vulns delta | 2 FIX + 12 PLAN + 25 legacy | `R20_DEPENDABOT_DELTA.md` |
| Retiro obsoletos | DRY-RUN PASS, NO ejecutado | `scripts/retire-obsolete-components.sh` |
| App Reclamos | sin tocar (0 alertas open) | §delta 2.4 |

## G8 — XLSX binario real

Stub TSV (`#XLSX-STUB\tv1\n…`) reemplazado por workbook ExcelJS real.
Nuevos: `exports/pedidos-xlsx.ts` + `stock-xlsx.ts` (`wb.xlsx.writeBuffer()`).
Repository `serialize()` ahora `async` y devuelve Buffer. Route handler
emite `Uint8Array` (no `.toString`). Columnas canónicas preservadas (18 pedidos,
6 stock). Tests parsean via `wb.xlsx.load()` + validan magic bytes ZIP +
number cells (precio/subtotal) sin sufijo `k/M` (feedback QuilGym).
**62/62 test files PASS, 741/745 tests PASS**, typecheck + lint limpios.

## G9 — preflight bloqueante

Staging existe (`app-vendedores-staging`, project num 60275089405). Falta:
(a) alias `staging` en `.firebaserc` (hay target hosting, no project
alias); (b) OK explícito ventana R20 §PF-10; (c) acceso verificado a
Firestore/App Check staging. Decisión: **NO deploy**, honra "NO deployar
si no autorizado — documentar preflight". Procedimiento R19 queda
listo para ejecución humana.

## H1-H5 diferenciadas

Tres docs independientes:
- **Firebase (H1F-H5F):** Auth domains, reCAPTCHA Enterprise, Maps
  referrers, Secrets staging (0 por default), Comms 48h plantilla.
- **GitHub (H1G-H5G):** PATCH ruleset `Protect main` id literal
  **17562241** (§6) agregando `modern-ci-aggregator`, preservando 4
  checks legacy + `bypass_actors:[]` + 3 rules estructurales. H5G cierra
  ruleset secundario `R19/*` (no se crea).
- **R19 map:** consolida referencias R19 ↔ R20.

## Vulns delta

Snapshot `state=open`: **39 abiertas** (R19 tenía 40). **+6 nuevas**
(#344/345/346/347/348/350), **-7 cerradas** por overrides R19. "+7 a 47"
del brief = total acumulado histórico (incluye auto-dismissed). Fix
aplicados en este PR:
- `functions/package.json` → `websocket-driver ^0.8.0` cubre #346 high,
  #347 critical, #348 high. Lockfile verificado: `websocket-driver@0.8.3`.
- `modern/package.json` → `pnpm.overrides["uuid@<12.0.1"] = "^12.0.1"`
  cubre #350. Cadena `exceljs > uuid` resuelve a `12.0.1`. Suite PASS.

**12 PLAN:** vitest `3→4` major (modern). Épica R21 separada
(~30 archivos). **25 legacy:** `backend-new/` + `frontend-new/`
tratadas por retiro (no bumps). **App Reclamos:** 0 open, overrides
R19 estables.

## Retiro obsoletos

`scripts/retire-obsolete-components.sh` dry-run PASS para
`backend-new/` y `frontend-new/`: sin workflow, sin import real, sin
script root que las referencie. Modo execute haría `git mv` a
`archive/<name>-20261201/` + genera `README.archive.md`. **NO
ejecutado en este PR.** Referencias residuales en docs/comments
no bloquean.

## Restricciones

Sin `gh pr merge --admin`. Sin `SKIP_PREPUSH`. Sin deploy. Sin cambios
GitHub Pages. Sin tocar escritor SAP. Sin ampliar App Reclamos. Sin
borrado destructivo. Sin credenciales.

## Entregables

2 módulos XLSX + repo refactor + binary route + 3 tests. Overrides en
`functions` y `modern`. Script retiro. 4 docs R20 + este informe. Copia
en `Desktop\R20_Frente_F\`.
