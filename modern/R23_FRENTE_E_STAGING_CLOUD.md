# R23 Frente E — Staging moderno cloud

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento`

## 0. Estado

**PENDING_HUMAN (depende de `R23_FRENTE_E_TERRAFORM_APPLY.md` unblock).**

El staging cloud productivo (URL accesible desde celular + PC, aislado, con SAP mock + datos sintéticos + 20 módulos certificables) requiere que primero se complete el `terraform apply` de la infraestructura. Mientras tanto:

## 1. Preparado

Todo el material para el staging cloud post-apply está listo:

### 1.1 Infra
- Terraform `modern/infra/terraform/r23-staging/` — ver `R23_FRENTE_E_TERRAFORM_PLAN.md` y `R23_FRENTE_E_TERRAFORM_APPLY.md`.
- Costo mensual proyectado: $12,13/mes (compute+storage+backups+VPC conn+AR).
- Dentro de budget target $100 — holgura $14,75 incluyendo baseline $73,12.

### 1.2 Imágenes Docker
- `modern/infra/docker/Dockerfile.api` (Hono) — existente.
- `modern/infra/docker/Dockerfile.web` (Next.js) — existente.
- Build + push a `us-central1-docker.pkg.dev/app-vendedores-staging/shimano-staging-docker/` **post-apply**.

### 1.3 Datos sintéticos
- Script `modern/scripts/staging-seed-synthetic.ts` ya genera datos sintéticos para el stack local.
- Post-apply: ejecutar apuntando a Cloud SQL vía Cloud SQL Proxy + VPC connector:
  ```powershell
  gcloud sql connect shimano-staging-pg --user=shimano_app --project=app-vendedores-staging
  # obtener DATABASE_URL desde Secret Manager (runbook operativo fuera del repo).
  # Referencia conceptual: leer la versión 'latest' del secret 'shimano-staging-db-url'
  # mediante los procedimientos de acceso autorizados (ver `procedimientos de acceso`
  # en CLAUDE.md §seguridad).
  # ejecutar seed desde workstation con Cloud SQL Proxy activo
  ```

### 1.4 Auth test
- Firebase Auth Emulator ya en uso local (puerto 9099).
- Para staging cloud: usar Firebase Auth real en proyecto `app-vendedores-staging` con usuarios test aislados. API keys separadas, sin colisionar con prod.

### 1.5 SAP mock
- Mock contract ya definido (R22 §SAP). No se activa `SAP_ADAPTER_ENABLED` (R23 §prohibiciones).
- Post-apply: el staging arranca con `SAP_SYNC_ENABLED=false` y responde a `/api/health` pero no sincroniza con SAP real.

## 2. Criterios de certificación (R23 §15 enumerados)

Checklist a ejecutar tras `terraform apply` + imágenes + seed:

| # | Criterio | Modo prueba | Pre-apply status | Post-apply status |
|---:|---|---|---|---|
| 1 | Login (Firebase Auth test) | manual Mariano | ✅ local | PENDING cloud |
| 2 | Navegación global | manual + Playwright E2E | ✅ local | PENDING cloud |
| 3 | 20 módulos operativos | Playwright E2E suite R22 | ✅ local | PENDING cloud |
| 4 | Roles (admin/vendedor/VDE) | RBAC test harness R22 | ✅ local | PENDING cloud |
| 5 | Persistencia | PG commits | ✅ local | PENDING cloud |
| 6 | Operaciones CRUD | smoke tests | ✅ local | PENDING cloud |
| 7 | Exports XLSX | GET /exports/pedidos | ✅ local (medido: 54ms p50, 884ms p95) | PENDING cloud |
| 8 | SAP mock | smoke `/api/health` + `SAP_SYNC_ENABLED=false` | ✅ | PENDING cloud |
| 9 | Migraciones SQL | `pnpm db:migrate` apunta a Cloud SQL | ✅ local | PENDING cloud |
| 10 | Reconciliación | compare local vs cloud | — | PENDING |
| 11 | Backup/restore | `gcloud sql backups create|restore` | — | PENDING |
| 12 | Carga sostenida | `load-test-finops.mjs --base=https://cloud-run-api-url` | ✅ local 15c/180s | PENDING cloud |
| 13 | Security review | OWASP ZAP contra URL staging cloud | — | PENDING |
| 14 | Mobile responsive | DevTools + celular real | ✅ local | PENDING cloud |
| 15 | Desktop | Chrome/Edge/Firefox | ✅ local | PENDING cloud |
| 16 | PWA offline | service worker | ✅ local | PENDING cloud |
| 17 | Cold starts | Cloud Run first-request timing | — | PENDING (medir post-apply) |

## 3. URLs esperadas post-apply

Una vez `terraform apply` complete + imágenes reales desplegadas:

| Rol | URL | Protección |
|---|---|---|
| Web | `https://shimano-staging-web-<hash>-uc.a.run.app` | pública (allUsers) — R23 §15 permite |
| API | `https://shimano-staging-api-<hash>-uc.a.run.app` | privada (solo SA web) |

Las URLs reales se conocen post-apply (output `cloud_run_api_url` y `cloud_run_web_url`).

## 4. Aislamiento R23 §15

| Dimensión | Separación |
|---|---|
| Identidades | SAs separados (`shimano-staging-api-sa`, `shimano-staging-web-sa`); Firebase Auth project separado |
| Datos | Cloud SQL `shimano-staging-pg` aislado del productivo; dataset sintético solo |
| Bases | DB name `shimano_vendedores` en staging ≠ nombre prod |
| Secretos | Secret Manager namespace `shimano-staging-*` prefijo; sin credenciales prod |
| Red | VPC `shimano-staging-vpc` aislada; no peering con prod |
| Permisos escritura prod | 0 — SAs staging no tienen rol alguno en `<PROJECT_PROD>` |
| Datos reales | 0 — solo sintéticos |

## 5. Entrega post-apply a Mariano

Una vez terminado el flujo (install → apply → push imágenes → seed → certificación):

1. URL web staging accesible desde navegador celular + PC.
2. Credencial test (ej: `admin@staging.local` / contraseña share one-time via canal seguro).
3. Reporte checklist §2 completo con resultados.
4. Snapshot cold starts medidos (p50 primer request post-idle).
5. Costo real primera semana (observar billing dashboard GCP).

## 6. Rollback / tear-down

Si el staging cloud resulta inadecuado o excede budget:
```powershell
cd modern/infra/terraform/r23-staging
terraform destroy -var-file=staging.tfvars
```
Costo tear-down: 0 — ningún recurso tiene commit/CUD. Hasta la fecha de destroy se cobra prorateado.

---

**Estado final:** PENDING_HUMAN hasta `terraform apply`.
**Autor:** R23 Frente E · **Owner del unblock:** Mariano.
