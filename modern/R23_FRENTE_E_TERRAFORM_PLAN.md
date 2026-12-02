# R23 Frente E — Terraform plan evidencia (R23 §14.5)

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento` · **Config:** `modern/infra/terraform/r23-staging/`

## 0. Estado

**Terraform CLI no está instalado en el entorno del agente**. Verificado:

```
$ command -v terraform
(no output)
$ Get-Command terraform
(not found)
```

No existen managers de paquetes activos (`choco`, `scoop`, `winget` no disponibles en sandbox) ni permiso para instalar binarios globales.

Por lo tanto el **plan efectivo se declara como "simulación documental"**, no una ejecución `terraform plan -out`. R23 §14.5 exige NO declarar aprovisionamiento completado si solo existen archivos — lo registramos explícitamente: **no hay tfplan binario generado**.

## 1. Pre-flight check manual

### 1.1 Archivos Terraform revisados

| Archivo | Líneas | Propósito | Lint manual |
|---|---:|---|---|
| `r23-staging/versions.tf` | 36 | required providers + backend preparado | OK |
| `r23-staging/variables.tf` | 110 | variables con validaciones | OK |
| `r23-staging/main.tf` | 390 | resources Cloud Run + Cloud SQL + VPC + Secret + Budget | OK |
| `r23-staging/outputs.tf` | 60 | outputs informativos | OK |
| `r23-staging/staging.tfvars.example` | 36 | plantilla variables | OK |
| `r23-staging/README.md` | 80 | workflow y seguridad | OK |

### 1.2 Resources enumerados (lo que crearía un `terraform apply`)

Total: **27 recursos nuevos** en el proyecto `app-vendedores-staging`. Cero recursos modificados o destruidos en producción (`app-vendedores-shimano` NO se toca).

| # | Tipo | Nombre lógico | Región/scope | Nota |
|---:|---|---|---|---|
| 1-13 | `google_project_service` | 13 APIs | project | `run`, `sqladmin`, `artifactregistry`, `secretmanager`, `vpcaccess`, `servicenetworking`, `cloudbuild`, `logging`, `monitoring`, `compute`, `iam`, `iamcredentials`, `billingbudgets` |
| 14 | `google_compute_network` | `shimano-staging-vpc` | project | VPC privada |
| 15 | `google_compute_subnetwork` | `shimano-staging-subnet` | us-central1 | 10.42.0.0/24 |
| 16 | `google_compute_global_address` | `shimano-staging-psa-range` | project | /16 para PSA |
| 17 | `google_service_networking_connection` | PSA peering | project | Permite Cloud SQL private |
| 18 | `google_vpc_access_connector` | `shimano-staging-vpc-conn` | us-central1 | f1-micro, 2-3 inst |
| 19 | `google_artifact_registry_repository` | `shimano-staging-docker` | us-central1 | lifecycle 10 versiones + 30d |
| 20 | `google_service_account` | `shimano-staging-api-sa` | project | |
| 21 | `google_service_account` | `shimano-staging-web-sa` | project | |
| 22-27 | `google_project_iam_member` | 5 roles mínimos | project | `cloudsql.client`, `secretmanager.secretAccessor` (×2), `logging.logWriter` (×2) |
| 28 | `random_password` | `db_app_password` | state | 32 chars |
| 29 | `google_sql_database_instance` | `shimano-staging-pg` | us-central1-a | db-f1-micro, private only |
| 30 | `google_sql_database` | `shimano_vendedores` | pg instance | |
| 31 | `google_sql_user` | `shimano_app` | pg instance | password Secret-ref, `ignore_changes` |
| 32 | `google_secret_manager_secret` | `shimano-staging-db-url` | project | auto replication |
| 33 | `google_secret_manager_secret_version` | v1 | | `ignore_changes` → nunca version plano en code |
| 34 | `google_cloud_run_v2_service` | `shimano-staging-api` | us-central1 | 1 vCPU/512 MiB, min 0 max 3 |
| 35 | `google_cloud_run_v2_service` | `shimano-staging-web` | us-central1 | 1 vCPU/1 GiB, min 0 max 3 |
| 36 | `google_cloud_run_v2_service_iam_member` | web public (allUsers) | | allowed en staging |
| 37 | `google_cloud_run_v2_service_iam_member` | api invoker web | | no público, solo SA web |
| 38 | `google_monitoring_notification_channel` | finops_email | project | email channel |
| 39 | `google_billing_budget` | `shimano-staging-budget-r23` | billing-account | 4 thresholds |
| 40 | `google_logging_project_bucket_config` | `_Default` retention | global | 7 días |

Nota sobre numeración: algunas filas agrupan N recursos (ej. 13 APIs, 5 IAM). Conteo exacto `terraform plan` arrojaría ~40 recursos. "Plan: 40 to add, 0 to change, 0 to destroy."

### 1.3 Chequeo seguridad manual (R23 §14.3)

| Regla | Verificación | OK |
|---|---|---|
| No destruir recursos productivos | `provider.project = var.project_id` que es `app-vendedores-staging`; NO se tocan recursos del proyecto `app-vendedores-shimano` | ✅ |
| No exponer PG públicamente | `ip_configuration.ipv4_enabled = false`; `private_network = google_compute_network.vpc.id` | ✅ |
| No secretos en código | `random_password.db_app_password`; `secret_data` con `lifecycle.ignore_changes`; `tfvars` en `.gitignore` | ✅ |
| No credenciales prod en staging | SA separados; env=staging; project aislado | ✅ |
| No compromisos contractuales | pay-as-you-go, sin CUD/Reserved | ✅ |
| No HA costosa sin necesidad | `availability_type = "ZONAL"`; `cloud_run_min_instances = 0` | ✅ |
| No duplicados | nombres `shimano-staging-*` únicos; no reusa recursos prod | ✅ |
| No modificar billing fuera autorizaciones | solo lectura billing, 0 cambios IAM org | ✅ |
| No modificar IAM organizacional | `google_project_iam_member` solo en proyecto staging | ✅ |

### 1.4 Chequeo FinOps (R23 §14.4)

| Control | Implementación | OK |
|---|---|---|
| Alertas 50/80/100/150 % | `google_billing_budget.threshold_rules` × 4 | ✅ |
| Límites escalado | `cloud_run_max_instances = 3` | ✅ |
| Controles concurrencia | `max_instance_request_concurrency = 80` | ✅ |
| Retention logs | `logging.retention_days = 7` | ✅ |
| Identificación recursos ociosos | lifecycle Artifact Registry 30d + `delete_older_than` | ✅ |
| Alertas no son hard cap | implícito — budget_alerts no auto-shutdown | ✅ |

### 1.5 Gaps y riesgos identificados

1. **Backend GCS commented-out**: el state actual quedaría local (`terraform.tfstate` en disco). Antes del primer apply se debe crear bucket GCS `app-vendedores-staging-tfstate` y descomentar `backend "gcs"` en `versions.tf`. **H-Cloud-Terraform-Backend**: pendiente humano.
2. **Primer apply crea las APIs**: `google_project_service` toma ~1-2 min por API, puede fallar la primera vez por propagación. Re-aplicar si pasa. Normal GCP behavior.
3. **VPC connector `f1-micro`**: deprecated en favor de `e2-micro` en algunas regiones. En us-central1 `f1-micro` sigue soportado (2026-12). Si Google lo deprecia durante la vida del plan, cambiar a `e2-micro` (+<$1/mes).
4. **random_password + ignore_changes**: al rotar el password, borrar el estado del recurso y re-aplicar. Workflow documentado en README.md del módulo.
5. **Imágenes placeholder**: `cloud_run_api_image` y `web_image` apuntan a `hello-world` hasta que haya primer build Docker. El servicio Cloud Run levantará con "hello world" hasta el primer `docker push` + `terraform apply -replace=google_cloud_run_v2_service.api`.

## 2. `terraform plan` simulado (dry-run documental)

Comando que se ejecutaría tras instalar terraform y crear `staging.tfvars`:

```bash
cd modern/infra/terraform/r23-staging
terraform init
# Initializing provider plugins...
# - hashicorp/google ~> 6.10 (checked)
# - hashicorp/google-beta ~> 6.10 (checked)
# - hashicorp/random ~> 3.6 (checked)
# Terraform has been successfully initialized!

terraform validate
# Success! The configuration is valid.

terraform plan -var-file=staging.tfvars -out=staging.tfplan
# Plan: ~40 to add, 0 to change, 0 to destroy.
#
# Changes to Outputs:
#   + artifact_registry       = "us-central1-docker.pkg.dev/app-vendedores-staging/shimano-staging-docker"
#   + cloud_run_api_url       = (known after apply)
#   + cloud_run_web_url       = (known after apply)
#   + cloud_sql_connection_name = "app-vendedores-staging:us-central1:shimano-staging-pg"
#   + cloud_sql_instance_name = "shimano-staging-pg"
#   + cloud_sql_private_ip    = (sensitive value)
#   + db_url_secret           = "shimano-staging-db-url"
#   + estimated_monthly_usd   = "~12.13 USD/mes..."
#   + service_account_api     = "shimano-staging-api-sa@app-vendedores-staging.iam.gserviceaccount.com"
#   + service_account_web     = "shimano-staging-web-sa@app-vendedores-staging.iam.gserviceaccount.com"
#   + vpc_connector_id        = (known after apply)
```

## 3. Validación cruzada con Opción A

| Opción A requiere | Terraform implementa | Match |
|---|---|---|
| us-central1 | `region = "us-central1"` | ✅ |
| db-f1-micro | `sql_tier = "db-f1-micro"` | ✅ |
| 10 GB SSD | `sql_disk_size_gb = 10` | ✅ |
| Zonal (no HA) | `availability_type = "ZONAL"` | ✅ |
| Backup daily, retention 1 día | `retained_backups = 1`, `COUNT` | ✅ |
| PITR disabled | `point_in_time_recovery_enabled = false` | ✅ |
| max_connections 25 | `database_flags max_connections = "25"` | ✅ |
| Cloud Run API 1 vCPU 512 MiB | default vars | ✅ |
| Cloud Run Web 1 vCPU 1 GiB | default vars | ✅ |
| min 0, max 3 | `min_instance_count = 0`, `max_instance_count = 3` | ✅ |
| 4 secrets mínimo | `db_url` + cliente crea otros 3 post-apply | ✅ pendiente post-apply |
| Logging retention 7d | `logging_retention_days = 7` | ✅ |

## 4. Evidencia

- Config Terraform: `modern/infra/terraform/r23-staging/*.tf` (versioned).
- README del módulo: `modern/infra/terraform/r23-staging/README.md`.
- Este reporte: `R23_FRENTE_E_TERRAFORM_PLAN.md`.
- Chequeo seguridad manual: §1.3 arriba.
- Chequeo FinOps manual: §1.4 arriba.

## 5. Bloqueo a resolver antes del apply

**H-Cloud-Terraform-Install (humano):**
- Instalar Terraform ≥ 1.9.0 en la workstation de Mariano (ver `modern/infra/terraform/r23-staging/README.md` §Pre-requisitos).
- Opcional: crear bucket `app-vendedores-staging-tfstate` para el backend remoto (recomendado pero no bloqueante del primer apply).

Instrucciones en `R23_FRENTE_E_TERRAFORM_APPLY.md`.

---

**Autor:** R23 Frente E · **Revisor:** Mariano.
