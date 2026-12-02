# R21 Frente E — F4 preparación final

**Fecha:** 2026-12-02 · **Rama:** `r21/frente-e-f4-preparacion` ·
**Base:** `origin/main@9d86543e`

## Tabla de gates

| Gate | Estado R20 | Estado R21 | Evidencia |
|------|-----------|-----------|-----------|
| **F4** runbook 26 pasos | READY | READY (sin cambios) | `R19_F4_RUNBOOK_FINAL.md` |
| **G8** XLSX modern | PASS (62 test files / 741 tests) | PASS modern + guía legacy | `R20_FRENTE_F_F4_VULNS.md` + `R21_G8_LEGACY_STAGING_XLSX.md` |
| **G9** staging CF | PREFLIGHT BLOQUEADO (PF-4) | PREFLIGHT PREPARADO, NO EJECUTADO | `.firebaserc` ampliado + `R21_G9_STAGING_PREFLIGHT.md` |
| **H1F-H3F** Firebase | DOCUMENTADO | DOCUMENTADO + secuenciado + URL corregida | `R21_H1_H5_FIREBASE_SECUENCIAL.md` |
| **H4F** Secrets staging | condicional, default 0 | **confirmado 0** (CF no declara `secrets:`) | `functions/index.js:1735-1742` |
| **H5F** Comms 48h | plantilla "mismo link" | plantilla con **nueva URL** | §H5F-01..03 |
| **Dominios** diferenciados | parcial | tabla completa + reglas | `R21_DOMINIOS_DIFERENCIADOS.md` |
| **SAP** operativo | sin tocar | sin tocar; `SAP_SL_PASSWORD` prod intacto | — |
| **GitHub Pages** | conservar | conservar durante y post F4 | §R-04 dominios |

## Qué se cambió en este PR

1. **`.firebaserc`**: agregado `projects.staging = app-vendedores-staging`
   (desbloquea R20 §G9 PF-4). Default PROD preservado. Agregado
   `targets.app-vendedores-shimano.hosting` con site ID real (verificado
   `firebase hosting:sites:list --project app-vendedores-shimano`). Sin
   colisión con site IDs staging (`app-legacy-staging`, `app-vendedores-staging`).
   `firebase use staging` y `firebase use default` ambos resuelven.
2. **`firebase.json`**: revisado, sin cambios. Soporta `--project staging`
   vía el alias nuevo. Hosting targets ya definidos. Functions codebase
   único; emulators intactos.
3. **Nuevos docs R21** (5):
   - `R21_G9_STAGING_PREFLIGHT.md` — 10 PF, procedure, rollback, OK
     requerido antes de Fase 2.
   - `R21_G8_LEGACY_STAGING_XLSX.md` — descarga legacy desde
     `app-legacy-staging.web.app` + comparación schema vs modern + regla
     "montos nunca abreviados".
   - `R21_DOMINIOS_DIFERENCIADOS.md` — tabla 5 dominios, 5 reglas de
     uso, instrucciones para humano.
   - `R21_H1_H5_FIREBASE_SECUENCIAL.md` — 8 pasos linealizados H1F-H5F;
     plantilla comms **corregida** (URL cambia, no es "el mismo link"
     como decía R20).
   - `R21_FRENTE_E_F4.md` — este informe.

## Verificaciones

- `firebase --version` → **15.27.0**.
- `firebase projects:list` → confirma `app-vendedores-shimano (default)`
  y `app-vendedores-staging`.
- `firebase hosting:sites:list --project app-vendedores-staging` →
  2 sites (`app-legacy-staging`, `app-vendedores-staging`).
- `firebase hosting:sites:list --project app-vendedores-shimano` → 1
  site (`app-vendedores-shimano`). No hay colisión de IDs.
- `firebase use staging` → `Now using alias staging (app-vendedores-staging)`.
- `firebase use default` → `Now using alias default (app-vendedores-shimano)`.
- Grep de `secrets:` dentro del bloque `getUsersDirectoryCF` (líneas
  1735-1804 de `functions/index.js`) → 0 matches. **H4F R20 correcto:
  deploy staging NO requiere copiar secrets prod.**

## Restricciones respetadas

- NO `gh pr merge --admin`.
- NO `SKIP_PREPUSH`.
- NO force-push no autorizado.
- NO deploy productivo.
- NO deploy staging ejecutado (preflight listo).
- NO se tocó el escritor SAP.
- NO se retira GitHub Pages (queda como respaldo).
- NO se copiaron credenciales productivas.
- NO se mezclan project IDs (allowlist guard respetada,
  `firebase-env-guard.js` no modificado).

## Bloqueos residuales

- G9 Fase 2 requiere: (a) OK explícito de Mariano, (b)
  `npm --prefix functions ci` en el runner de deploy, (c) ventana
  coordinada. Ninguno es técnico del repo.
- G8 cross-exporter requiere: (a) sesión Firebase Auth staging para
  descargar `legacy_pedidos.xlsx` desde `app-legacy-staging.web.app`,
  (b) token API staging para el modern. Guía completa en el doc G8.
- F4-S15 (`firebase deploy --only hosting --project default`) sigue
  siendo el único punto de no retorno del runbook y requiere
  autorización explícita.

## Copia en Desktop

El set completo R21 queda en `C:\Users\shimano.sandbox\Desktop\R21_Frente_E_F4\`.

## Entregables

- `.firebaserc` modificado (alias staging + targets).
- 5 docs R21 (G9, G8, dominios, H1F-H5F secuencial, informe).
- Pre-push gates esperados PASS (sin cambios de código src/tests).
- PR draft: `R21 Frente E — F4 preparación final + alias staging +
  G9 preflight`.

Palabras: ~555.
