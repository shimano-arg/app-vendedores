terraform {
  required_version = ">= 1.9.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.10"
    }
  }

  # NOTA: backend remoto GCS comentado. Habilitar antes del primer apply.
  # backend "gcs" {
  #   bucket = "shimano-tfstate-REEMPLAZAR"
  #   prefix = "nextjs_scaffold/env"
  # }
}
