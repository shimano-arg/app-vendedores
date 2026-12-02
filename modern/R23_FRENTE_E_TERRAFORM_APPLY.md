# R23 Frente E — Terraform apply evidencia (R23 §14.5)

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento`

## 0. Resultado del apply

**PENDING_HUMAN · H-Cloud-Terraform-Install + H-Cloud-Apply-Auth**

R23 §14.5 es explícito: **NO declarar aprovisionamiento completado si solo existen archivos Terraform**. Lo declaramos como pendiente humano.

## 1. Bloqueos

### 1.1 H-Cloud-Terraform-Install (crítico, bloquea apply)

**Síntoma:**
```
$ terraform version
bash: terraform: command not found
$ Get-Command terraform
Get-Command: Cannot find terraform.
```

**Causa:** Terraform CLI no está instalado en la workstation sandbox. Además, los managers de paquetes (`choco`, `scoop`, `winget`) no están disponibles para el agente.

**Resolución humana (5 minutos):**

Opción 1 — descarga directa desde HashiCorp:
```powershell
# 1. Descargar https://releases.hashicorp.com/terraform/1.9.8/terraform_1.9.8_windows_amd64.zip
# 2. Extraer terraform.exe a un folder del PATH, ej. C:\Users\shimano.sandbox\bin\
New-Item -ItemType Directory -Force "C:\Users\shimano.sandbox\bin"
Invoke-WebRequest -Uri "https://releases.hashicorp.com/terraform/1.9.8/terraform_1.9.8_windows_amd64.zip" -OutFile "$env:TEMP\terraform.zip"
Expand-Archive "$env:TEMP\terraform.zip" -DestinationPath "C:\Users\shimano.sandbox\bin\" -Force

# 3. Agregar al PATH (una sola vez, como admin si global, o solo usuario)
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*shimano.sandbox\bin*") {
  [Environment]::SetEnvironmentVariable("Path", $userPath + ";C:\Users\shimano.sandbox\bin", "User")
}

# 4. Abrir nueva terminal y verificar
terraform version
# Terraform v1.9.8 on windows_amd64
```

Opción 2 — Chocolatey si disponible:
```powershell
choco install terraform -y
```

### 1.2 H-Cloud-Apply-Auth (menor, se resuelve en sesión)

**Causa:** el agente tiene `gcloud auth list` activo con `bot.shimano.pesca@gmail.com`, no con la cuenta owner `erbinomariano@gmail.com`. Además, la aplicación de ADC (`gcloud auth application-default login`) puede requerir reautenticación para Terraform.

**Resolución humana (2 minutos):**
```powershell
gcloud config set account erbinomariano@gmail.com
gcloud auth application-default login --no-launch-browser
# seguir el flujo browser, pegar código
gcloud auth application-default set-quota-project app-vendedores-staging
```

## 2. Ejecución pendiente — plan y apply

Después de resolver 1.1 y 1.2:

```powershell
cd "C:\Users\shimano.sandbox\Desktop\APP VENDEDORES\modern\infra\terraform\r23-staging"

# 1. Preparar tfvars
Copy-Item staging.tfvars.example staging.tfvars
# Editar staging.tfvars — Mariano completa:
#   billing_account_id  (verificado 2026-12-02: 01D52D-BC3AA7-8D2ADB)
#   finops_alert_email  (ej: erbinomariano@gmail.com)

# 2. Inicializar providers
terraform init

# 3. Validar sintaxis
terraform validate

# 4. Plan guardado
terraform plan -var-file=staging.tfvars -out=staging.tfplan

# 5. Revisar plan — debe mostrar ~40 to add, 0 to change, 0 to destroy

# 6. Apply solo si plan OK
terraform apply "staging.tfplan"
```

**Tiempo estimado apply:** 15-20 minutos (Cloud SQL tarda ~10 min; VPC + VPC Connector ~5 min; Cloud Run + Artifact Registry ~2 min).

## 3. Checklist post-apply (R23 §14.5)

Una vez `terraform apply` complete sin errores:

- [ ] `terraform output` devuelve los IDs esperados
- [ ] `cloud_run_api_url` responde HTTP (aunque sea hello-world por ahora)
- [ ] `cloud_run_web_url` responde HTTP
- [ ] Cloud SQL `shimano-staging-pg` aparece en Console, status RUNNABLE
- [ ] Secret Manager `shimano-staging-db-url` tiene una versión
- [ ] Budget alert `shimano-staging-budget-r23` aparece en Billing
- [ ] Notification channel `finops_email` verifica entrega (test desde Console)
- [ ] VPC connector `shimano-staging-vpc-conn` status READY
- [ ] Artifact Registry `shimano-staging-docker` listo para `docker push`

## 4. Próximos pasos post-apply

1. **Build & push imágenes Docker** (modern/infra/docker/Dockerfile.api, Dockerfile.web):
   ```powershell
   gcloud auth configure-docker us-central1-docker.pkg.dev
   docker build -t us-central1-docker.pkg.dev/app-vendedores-staging/shimano-staging-docker/api:v1 -f modern/infra/docker/Dockerfile.api .
   docker push us-central1-docker.pkg.dev/app-vendedores-staging/shimano-staging-docker/api:v1
   # idem web
   ```

2. **Re-apply con imágenes reales**:
   ```powershell
   # editar staging.tfvars:
   # cloud_run_api_image = "us-central1-docker.pkg.dev/app-vendedores-staging/shimano-staging-docker/api:v1"
   terraform apply -var-file=staging.tfvars
   ```

3. **Seedear base** con `staging-seed-synthetic.ts` apuntando al nuevo Cloud SQL (via Cloud SQL Proxy + VPC connector).

4. **Validar** con la suite R23 §15 (20 módulos, roles, exports, SAP mock, cold starts, mobile, desktop, PWA).

5. **Sanitizar outputs sensibles** antes de commit (private_ip, service account keys si aparecen).

## 5. Evidencia a entregar post-apply

- `terraform.tfstate` NO se commitea (en `.gitignore`).
- `staging.tfplan` NO se commitea (binario).
- Outputs del apply se copian redacted a `R23_FRENTE_E_FINOPS_INFRA.md` sección "Recursos creados".
- Screenshots Console GCP → `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R23\evidencia\` (opcional).

## 6. Rollback contingencia

Si algo sale mal mid-apply:
```powershell
# Terraform mantiene el estado parcial. Para destruir recursos creados:
terraform destroy -var-file=staging.tfvars
# (Cloud SQL tarda ~5 min en destruir)
```

Si Cloud SQL quedó huérfano:
```powershell
gcloud sql instances delete shimano-staging-pg --project=app-vendedores-staging --quiet
```

## 7. Autorización

R23 §14 **autoriza explícitamente** `terraform apply` sin aprobación adicional, siempre que:
- Plan generado ✅ (§2)
- 0 cambios destructivos en producción ✅ (plan Opción A solo crea)
- Seguridad OK ✅ (`R23_FRENTE_E_TERRAFORM_PLAN.md` §1.3)
- Presupuesto ≤ $100 ✅ ($85,25 proyectado)
- Región seleccionada ✅ (us-central1, R23 §13)
- Mediciones ejecutadas ✅ (`R23_FRENTE_E_MEDICIONES_DIRECTAS.md`)
- Inventario existente ✅ (gcloud revisado §3 del BASELINE)
- Billing habilitado ✅ (verificado `gcloud billing projects describe`)

El único bloqueo operacional es **install Terraform + auth GCP** — ambos resolubles por Mariano en <10 minutos.

---

**Estado:** PENDING_HUMAN (H-Cloud-Terraform-Install, H-Cloud-Apply-Auth)
**Resolución estimada:** 10 minutos humanas + 20 minutos automatizadas (apply)
**Autor:** R23 Frente E · **Owner del unblock:** Mariano.
