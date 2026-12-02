# R23 Frente E — Terraform staging aprovisionamiento us-central1
# versions.tf

terraform {
  required_version = ">= 1.9.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.10"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 6.10"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Backend remoto recomendado antes del primer apply.
  # Descomentar cuando el bucket exista. R23 autoriza crearlo.
  # backend "gcs" {
  #   bucket = "app-vendedores-staging-tfstate"
  #   prefix = "r23-staging/env"
  # }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "google-beta" {
  project = var.project_id
  region  = var.region
}
