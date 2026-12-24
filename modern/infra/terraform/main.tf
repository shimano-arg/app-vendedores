# ============================================================
# main.tf - Scaffold Cloud Run + Cloud SQL + Artifact Registry
#
# IMPORTANTE: NO ejecutar `terraform apply` desde este scaffold.
# HCL solo para revision arquitectonica previa a aprobacion.
# Resolucion Consolidada N 3 Section 4.1 (vinculante 2026-11-30).
# ============================================================

locals {
  name_prefix = "shimano-vdd-${var.env}"

  # Costos estimados (USD/mes, region southamerica-east1, nov 2026):
  # dev:      Cloud SQL f1-micro (~9) + Cloud Run 0 min (~0-3)        => ~12 USD
  # test:     Cloud SQL f1-micro (~9) + Cloud Run 0 min (~5)          => ~14 USD
  # staging:  Cloud SQL db-custom-2-7680 (~55) + Cloud Run 1 min (~25) => ~80 USD
  # prod:     Cloud SQL db-custom-4-15360 HA (~220) + Cloud Run 2 min (~60) + egress (~15) => ~295 USD
}

# ------------------------------------------------------------
# APIs necesarias.
# ------------------------------------------------------------
resource "google_project_service" "required" {
  for_each = toset([
    "run.googleapis.com",
    "sqladmin.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "vpcaccess.googleapis.com",
    "servicenetworking.googleapis.com",
    "cloudbuild.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
  ])

  project = var.project_id
  service = each.value

  disable_on_destroy = false
}

# ------------------------------------------------------------
# Artifact Registry: repositorio de imagenes Docker.
# ------------------------------------------------------------
resource "google_artifact_registry_repository" "docker" {
  project       = var.project_id
  location      = var.region
  repository_id = "${local.name_prefix}-docker"
  description   = "Imagenes Docker para App Vendedores Shimano modernizada"
  format        = "DOCKER"

  depends_on = [google_project_service.required]
}

# ------------------------------------------------------------
# Cloud SQL: PostgreSQL 16.
# Red privada via Service Networking para que Cloud Run acceda
# sin exponer IP publica.
# ------------------------------------------------------------
resource "google_sql_database_instance" "pg" {
  project          = var.project_id
  name             = "${local.name_prefix}-pg"
  region           = var.region
  database_version = "POSTGRES_16"

  # NO permitir destruccion accidental en prod.
  deletion_protection = var.env == "prod"

  settings {
    tier              = var.sql_tier
    availability_type = var.env == "prod" ? "REGIONAL" : "ZONAL"
    disk_type         = "PD_SSD"
    disk_size         = var.sql_disk_size_gb
    disk_autoresize   = true

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = var.env != "dev"
      start_time                     = "04:00"
      transaction_log_retention_days = var.env == "prod" ? 7 : 1
    }

    maintenance_window {
      day          = 7 # domingo
      hour         = 5
      update_track = "stable"
    }

    database_flags {
      name  = "cloudsql.iam_authentication"
      value = "on"
    }

    database_flags {
      name  = "log_min_duration_statement"
      value = "500" # ms
    }

    ip_configuration {
      ipv4_enabled    = false
      private_network = null # Setear a self_link de VPC cuando se cree
      # authorized_networks = [] # vacio = privado
      ssl_mode = "ENCRYPTED_ONLY"
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_sql_database" "app" {
  project  = var.project_id
  name     = "shimano_vendedores"
  instance = google_sql_database_instance.pg.name
}

resource "google_sql_user" "app" {
  project  = var.project_id
  name     = "shimano_api"
  instance = google_sql_database_instance.pg.name
  type     = "BUILT_IN"
  # password viene de Secret Manager, NO hardcodear.
  password = "REEMPLAZAR_VIA_SECRET_MANAGER"
}

# ------------------------------------------------------------
# Cloud Run: API (Hono).
# ------------------------------------------------------------
resource "google_cloud_run_v2_service" "api" {
  project  = var.project_id
  name     = "${local.name_prefix}-api"
  location = var.region

  ingress = var.env == "prod" ? "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" : "INGRESS_TRAFFIC_ALL"

  template {
    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    containers {
      image = var.cloud_run_api_image

      ports {
        container_port = 8787
      }

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }
      }

      env {
        name  = "APP_ENV"
        value = var.env
      }

      env {
        name  = "API_PORT"
        value = "8787"
      }

      # DATABASE_URL viene de Secret Manager.
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = "${local.name_prefix}-db-url"
            version = "latest"
          }
        }
      }

      startup_probe {
        http_get {
          path = "/health"
        }
        initial_delay_seconds = 5
        timeout_seconds       = 3
        period_seconds        = 10
        failure_threshold     = 3
      }

      liveness_probe {
        http_get {
          path = "/health"
        }
        period_seconds  = 30
        timeout_seconds = 3
      }
    }
  }

  traffic {
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
    percent = 100
  }

  depends_on = [google_project_service.required, google_artifact_registry_repository.docker]
}

# ------------------------------------------------------------
# Cloud Run: Web (Next.js).
# ------------------------------------------------------------
resource "google_cloud_run_v2_service" "web" {
  project  = var.project_id
  name     = "${local.name_prefix}-web"
  location = var.region

  ingress = "INGRESS_TRAFFIC_ALL"

  template {
    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    containers {
      image = var.cloud_run_web_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }
      }

      env {
        name  = "NEXT_PUBLIC_APP_ENV"
        value = var.env
      }

      env {
        name  = "NEXT_PUBLIC_API_BASE_URL"
        value = google_cloud_run_v2_service.api.uri
      }

      env {
        name  = "PORT"
        value = "3000"
      }
    }
  }

  traffic {
    type    = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST"
    percent = 100
  }

  depends_on = [google_project_service.required, google_cloud_run_v2_service.api]
}

# ------------------------------------------------------------
# IAM: permitir invocacion publica SOLO en dev/test.
# staging/prod detras de IAP o Cloud Armor.
# ------------------------------------------------------------
resource "google_cloud_run_v2_service_iam_member" "web_public" {
  count    = var.env == "dev" || var.env == "test" ? 1 : 0
  project  = var.project_id
  location = google_cloud_run_v2_service.web.location
  name     = google_cloud_run_v2_service.web.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
