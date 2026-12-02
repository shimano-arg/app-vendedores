# R23 Frente E — Terraform staging aprovisionamiento us-central1
# variables.tf

variable "project_id" {
  description = "GCP project id para staging. Debe ser app-vendedores-staging."
  type        = string
}

variable "region" {
  description = "Region GCP. Decidido R23 §13: us-central1."
  type        = string
  default     = "us-central1"
  validation {
    condition     = contains(["us-central1", "southamerica-east1"], var.region)
    error_message = "Solo us-central1 (default R23) o southamerica-east1 (fallback futuro) aceptados."
  }
}

variable "env" {
  description = "Nombre entorno. Solo staging en este modulo."
  type        = string
  default     = "staging"
  validation {
    condition     = var.env == "staging"
    error_message = "Este modulo es solo para staging. Prod se aprovisiona desde modulo separado."
  }
}

variable "billing_account_id" {
  description = "Billing account id (sin prefijo billingAccounts/). Ej: 01D52D-BC3AA7-8D2ADB. Required para budget alerts."
  type        = string
  validation {
    condition     = can(regex("^[A-Z0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$", var.billing_account_id))
    error_message = "Formato invalido. Debe ser XXXXXX-XXXXXX-XXXXXX."
  }
}

variable "finops_alert_email" {
  description = "Email destino para budget alerts FinOps (50/80/100/150 %)."
  type        = string
  validation {
    condition     = can(regex("^[^@]+@[^@]+\\.[^@]+$", var.finops_alert_email))
    error_message = "Formato email invalido."
  }
}

variable "budget_amount_usd" {
  description = "Target budget mensual USD. R23 §12.1 impone 100. No subir sin autorizacion."
  type        = number
  default     = 100
  validation {
    condition     = var.budget_amount_usd >= 50 && var.budget_amount_usd <= 150
    error_message = "budget entre USD 50 y USD 150 (R23 §12.1)."
  }
}

variable "sql_tier" {
  description = "Cloud SQL tier. R23 Opcion A = db-f1-micro."
  type        = string
  default     = "db-f1-micro"
}

variable "sql_disk_size_gb" {
  description = "Storage SSD Cloud SQL. R23 Opcion A = 10 GB."
  type        = number
  default     = 10
}

variable "cloud_run_api_cpu" {
  description = "CPU Cloud Run API. 1 vCPU (medicion R23: usa <5%)."
  type        = string
  default     = "1"
}

variable "cloud_run_api_memory" {
  description = "RAM Cloud Run API. 512Mi (medicion R23 burst: 111 MB RSS)."
  type        = string
  default     = "512Mi"
}

variable "cloud_run_web_cpu" {
  description = "CPU Cloud Run Web."
  type        = string
  default     = "1"
}

variable "cloud_run_web_memory" {
  description = "RAM Cloud Run Web. 1Gi (medicion R23 burst: 438 MB RSS)."
  type        = string
  default     = "1Gi"
}

variable "cloud_run_min_instances" {
  description = "min_instance_count. 0 para staging (cold start aceptable)."
  type        = number
  default     = 0
}

variable "cloud_run_max_instances" {
  description = "max_instance_count. 3 para staging (holgado vs load esperado)."
  type        = number
  default     = 3
}

variable "cloud_run_api_image" {
  description = "Imagen Docker API. Ej: us-central1-docker.pkg.dev/<proj>/shimano-staging-docker/api:<tag>. Default placeholder usa hello-world; override en tfvars con image real post-build."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "cloud_run_web_image" {
  description = "Imagen Docker Web."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "logging_retention_days" {
  description = "Retention Cloud Logging. 7d para staging."
  type        = number
  default     = 7
}
