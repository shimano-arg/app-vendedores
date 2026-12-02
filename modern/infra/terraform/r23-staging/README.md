# R23 Frente E — Terraform staging aprovisionamiento

Configuración Terraform **completa, autocontenida y aplicable** para el aprovisionamiento staging R23 Frente E según la Opción A (`R23_FRENTE_E_PROPUESTA_A_VS_B.md`).

**Diferencia con `infra/terraform/*.tf` del repo raíz:** aquel scaffold R19 tiene recursos duplicados (`pg` y `pg_r19`, `api` y `api_r19`) y gaps sin resolver (password placeholder, sin VPC, variables faltantes). Este directorio es la implementación limpia que ejecuta el plan R23.

## Fuente de la decisión

- Región: `us-central1` (ver `R23_FRENTE_E_REGION_DECIDIDA.md`)
- Tier: `db-f1-micro` + Cloud Run 1 vCPU / 512 MiB API / 1 GiB Web, min 0
- Baseline: `origin/main@4414a4bd`
- Costo proyectado staging: $12,13/mes (total con baseline histórico: $85,25/mes)

## Pre-requisitos para `terraform apply`

1. `terraform >= 1.9.0` instalado (descargar https://developer.hashicorp.com/terraform/install).
2. `gcloud auth application-default login` (usar cuenta con rol `roles/owner` o equivalente en proyecto `app-vendedores-staging`).
3. Billing habilitado en `app-vendedores-staging` (verificado 2026-12-02: `billingAccounts/01D52D-BC3AA7-8D2ADB`).
4. Variables en `staging.tfvars` (no versionado, ver `staging.tfvars.example`).

## Workflow

```bash
cd modern/infra/terraform/r23-staging
cp staging.tfvars.example staging.tfvars
# editar staging.tfvars — completar billing_account_id y finops_alert_email

terraform init
terraform plan -var-file=staging.tfvars -out=staging.tfplan
# revisar plan: 0 destroys, 0 modifications a producción, 0 secrets inline

terraform apply "staging.tfplan"
```

## Recursos aprovisionados

| Recurso | Nombre | Notas |
|---|---|---|
| VPC | `shimano-staging-vpc` | privada, solo para staging |
| Service Networking | `shimano-staging-psa` | para Cloud SQL private IP |
| Cloud SQL | `shimano-staging-pg` | `db-f1-micro`, zonal, backup daily, PITR off |
| Cloud SQL DB | `shimano_vendedores` | app DB |
| Cloud SQL User | `shimano_app` | random_password 32 chars, almacenado en Secret Manager |
| Artifact Registry | `shimano-staging-docker` | Docker images, 5 GB retention 30d |
| Cloud Run API | `shimano-staging-api` | Hono, 1 vCPU, 512 MiB, min 0, max 3 |
| Cloud Run Web | `shimano-staging-web` | Next.js, 1 vCPU, 1 GiB, min 0, max 3 |
| Service Accounts | `shimano-staging-api-sa`, `shimano-staging-web-sa` | mínimo privilegio |
| Secret Manager | `shimano-staging-db-url` | URL con password rotada |
| VPC Connector | `shimano-staging-vpc-conn` | Cloud Run ↔ Cloud SQL private |
| Budget alert | `shimano-staging-budget` | 50 %, 80 %, 100 %, 150 % de $100 |
| Notification channel | `finops-staging-email` | email a `finops_alert_email` |

## Seguridad aplicada (R23 §14.3)

- Cloud SQL con **solo private IP** (sin `authorized_networks`, sin `ipv4_enabled=true`).
- VPC Connector obligatorio para que Cloud Run acceda a la DB.
- Password DB generada con `random_password` + `lifecycle.ignore_changes` → nunca aparece en `terraform.tfvars` ni en el estado plano.
- Service Accounts separados para API, Web, con permisos mínimos (`roles/cloudsql.client`, `roles/secretmanager.secretAccessor`).
- `env` variable marca entorno `staging` para alerts + logs.

## Rollback

```bash
# Si algo sale mal:
terraform destroy -var-file=staging.tfvars
# Nota: Cloud SQL con deletion_protection=false (dev/staging). Prod tendría protección.
```

## Observabilidad y FinOps

- Logging retention 7 días (staging desechable).
- Budget alert 100 % de $100/mes → envía email a `finops_alert_email`.
- Al final de este frente E, verificar en Console que no se activó ninguna alerta inesperada.

## Pending humano

Ver `R23_FRENTE_E_TERRAFORM_APPLY.md` sección "H-Cloud-Terraform-Install" para el bloqueo.
