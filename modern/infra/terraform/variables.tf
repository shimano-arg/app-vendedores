variable "project_id" {
  description = "GCP project id (ej. shimano-crm-prod, shimano-crm-staging)."
  type        = string
}

variable "region" {
  description = "Region GCP primaria. southamerica-east1 (Sao Paulo) para baja latencia AR."
  type        = string
  default     = "southamerica-east1"
}

variable "env" {
  description = "Nombre de entorno. dev|test|staging|prod. Controla tiers, replicacion, min_instances."
  type        = string
  validation {
    condition     = contains(["dev", "test", "staging", "prod"], var.env)
    error_message = "env debe ser uno de: dev, test, staging, prod."
  }
}

variable "sql_tier" {
  description = "Tier Cloud SQL. db-f1-micro en dev/test, db-custom-2-7680 en staging, db-custom-4-15360 en prod."
  type        = string
  default     = "db-f1-micro"
}

variable "sql_disk_size_gb" {
  description = "Tamano inicial disco PD-SSD. Autoresize habilitado."
  type        = number
  default     = 10
}

variable "cloud_run_min_instances" {
  description = "Min instancias Cloud Run. 0 en dev (cold start OK), 1+ en staging/prod."
  type        = number
  default     = 0
}

variable "cloud_run_max_instances" {
  description = "Max instancias Cloud Run."
  type        = number
  default     = 5
}

variable "cloud_run_cpu" {
  description = "CPU por instancia Cloud Run (1, 2, 4)."
  type        = string
  default     = "1"
}

variable "cloud_run_memory" {
  description = "Memoria por instancia Cloud Run."
  type        = string
  default     = "512Mi"
}

variable "cloud_run_api_image" {
  description = "Imagen Docker API en Artifact Registry. Ej: southamerica-east1-docker.pkg.dev/<proj>/shimano/api:<tag>."
  type        = string
  default     = ""
}

variable "cloud_run_web_image" {
  description = "Imagen Docker Web en Artifact Registry."
  type        = string
  default     = ""
}

variable "allowed_ingress_cidrs" {
  description = "CIDRs permitidos cuando se usa ingress interno. Vacio = permitir todos."
  type        = list(string)
  default     = []
}

# ============================================================
# R7 §9 (2026-11-30): toggles local-first.
# Defaults seguros: staging + prod APAGADOS por default para evitar
# despliegues accidentales desde el scaffold.
# Ver FINOPS_R7_RECONCILIACION.md §4 para contexto completo.
# ============================================================

variable "staging_enabled" {
  description = "Si false (default), no desplegar Cloud SQL ni Cloud Run para staging. Staging se levanta on-demand con flag explicito."
  type        = bool
  default     = false
}

variable "prod_enabled" {
  description = "Si false (default), no desplegar nada en prod. Solo activar en corte F4 con aprobacion explicita de Mariano."
  type        = bool
  default     = false
}

variable "cloud_sql_enabled" {
  description = "Permite skip de Cloud SQL para dev/test (que corren local con Docker). Default true preserva compat scaffold."
  type        = bool
  default     = true
}

variable "scale_to_zero" {
  description = "Si true (default), fuerza Cloud Run min_instances = 0 (incluso staging/prod). Reduce costo a cambio de cold start 1.5-3s."
  type        = bool
  default     = true
}
