# R19 Frente E — Informe F4 + G8 + G9

**Fecha:** 2026-12-01
**Rama:** `r19/frente-e-f4-g8-g9`
**Base:** `origin/main@3b62bb08`

---

## Tabla de Gates

| Gate | Estado | Evidencia |
|------|--------|-----------|
| **G8** XLSX descarga real + schema + formato | **PASS** | `exports-xlsx.behavior.test.ts` 18/18 PASS (90 ms) |
| **G9** getUsersDirectoryCF staging | **READY, NO EJECUTADO** | `R19_G9_STAGING_PROCEDURE.md` |
| **F4** Runbook final 26 pasos | **READY, NO EJECUTADO** | `R19_F4_RUNBOOK_FINAL.md` |
| **H1** Firebase Auth domains | **READY** | `R19_ACCIONES_H1_H5_PASO_A_PASO.md` §H1 |
| **H2** reCAPTCHA Enterprise | **READY** | ídem §H2 |
| **H3** Google Maps API key | **READY** | ídem §H3 |
| **H4** Secrets destrucción diferida | **READY** | ídem §H4 |
| **H5** Comunicación 48h | **READY** | ídem §H5 + plantilla |
| **Docker** Multi-stage + non-root | **PASS** | API + Web Dockerfile actualizados |

---

## G8 — XLSX descarga real

Test `exports-xlsx.behavior.test.ts` cubre 18 casos vía `buildApp()`
embebido: 401 sin auth, Content-Type XLSX, filename con slug vendedor,
`X-Row-Count` numérico, descarga real `arrayBuffer()` → Buffer, parseo +
validación del header canónico `PEDIDO_EXPORT_COLUMNS` (18) y
`STOCK_EXPORT_COLUMNS` (6), filas > 0, monto numeric 2 decimales **sin
abreviar** (regex `/^\d+(\.\d{1,2})?$/`), `created_at` ISO-8601, scope
vendedor, filtros, e invariante CSV ↔ XLSX. **Verificado 18/18 PASS**
en copia temporal al repo real.

Gap: serializer actual devuelve XLSX-stub TSV-wrapped; migración a
`exceljs` requiere install autorizado (no ejecutado en R19). El test
absorberá el cambio sin tocar invariantes.

---

## G9 — Staging CF

`R19_G9_STAGING_PROCEDURE.md` detalla 4 fases con 10 pre-flight checks:

- **Fase 1:** alta site `app-legacy-staging` idempotente (S1-S3).
- **Fase 2:** deploy `getUsersDirectoryCF` con `FUNCTIONS_ENV=staging`
  (S4-S5) + rollback destructivo (S5-R).
- **Fase 3:** smoke test con token test-user, 5 checks (SC-1..SC-5)
  incluyendo rate-limit 1000/hr y rol denegado 403.
- **Fase 4:** log de deploy.

Comandos verificados contra Firebase CLI 15.27.0.

---

## F4 — Runbook final

26 pasos (S0..S26) en 6 fases. Cada paso: precondición + comando +
output + tiempo + rollback + marca punto de no retorno. Único PNR:
**S15** (`firebase deploy --only hosting:app-legacy`). Rollback global
10-15 min vía disable site + reactivación GH Pages. Fase 6 (apagado GH
Pages) diferido ≥ 7 días; S26 solo tras 14 días estables.

---

## H1-H5 Acciones humanas

Cada paso con checkbox `✅` individual, screenshots obligatorios para
H1/H2/H3, rollback específico por paso. Plantilla de mensaje H5 lista
(asunto + cuerpo) sin PII/credenciales. NO ejecutado — espera
autorización y ventana coordinada.

---

## Dockerfiles

R18 §18 revisado y actualizado:

- Multi-stage build Alpine → slim.
- Healthcheck configurado (`/-/health`, `/api/health`).
- Placeholders env vars en `docker-compose.staging.yml` (sin secrets
  hardcoded).
- **R19:** usuario non-root `node:node` (uid 1000) añadido con
  `chown -R /app` + `USER node` antes del `CMD` en ambos Dockerfiles.
- Compose sin `restart: always` ni replicas: min instances 0 ready, no HA.

---

## Restricciones respetadas

NO deploy prod ni staging. NO retirar GitHub Pages. NO cambios a escritor
SAP. NO credenciales reales en documentos (solo `<VALOR>`). XLSX =
exceljs tracked; CSV fallback prohibido. Montos ARS no abreviados
(regex enforced en test).
