# R23 Frente E — Terraform staging aprovisionamiento us-central1
# main.tf
#
# Opcion A seleccionada (R23_FRENTE_E_PROPUESTA_A_VS_B.md).
# Region decidida (R23_FRENTE_E_REGION_DECIDIDA.md).
#
# Seguridad R23 §14.3:
#   - Cloud SQL con private IP solo (sin ipv4 publico).
#   - Password DB generado con random_password + Secret Manager.
#   - Service Accounts minimo privilegio.
#   - No secretos en codigo/estado plano.

locals {
  name_prefix = "shimano-staging"
  common_labels = {
    env        = "staging"
    managed-by = "terraform-r23"
    owner      = "mariano-erbino"
    frente     = "e-finops-cloud"
  }
}

# ============================================================
# APIs necesarias
# ============================================================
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
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "billingbudgets.googleapis.com",
  ])

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

# ============================================================
# VPC + Service Networking (para Cloud SQL private)
# ============================================================
resource "google_compute_network" "vpc" {
  project                 = var.project_id
  name                    = "${local.name_prefix}-vpc"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
  depends_on              = [google_project_service.required]
}

resource "google_compute_subnetwork" "subnet" {
  project                  = var.project_id
  name                     = "${local.name_prefix}-subnet"
  ip_cidr_range            = "10.42.0.0/24"
  region                   = var.region
  network                  = google_compute_network.vpc.id
  private_ip_google_access = true
}

resource "google_compute_global_address" "psa_range" {
  project       = var.project_id
  name          = "${local.name_prefix}-psa-range"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 16
  network       = google_compute_network.vpc.id
}

resource "google_service_networking_connection" "psa" {
  network                 = google_compute_network.vpc.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.psa_range.name]
}

# Serverless VPC connector para Cloud Run → Cloud SQL
resource "google_vpc_access_connector" "connector" {
  project        = var.project_id
  provider       = google-beta
  name           = "${local.name_prefix}-vpc-conn"
  region         = var.region
  ip_cidr_range  = "10.42.1.0/28"
  network        = google_compute_network.vpc.name
  min_instances  = 2
  max_instances  = 3
  machine_type   = "f1-micro"
  depends_on     = [google_project_service.required]
}

# ============================================================
# Artifact Registry
# ============================================================
resource "google_artifact_registry_repository" "docker" {
  project       = var.project_id
  location      = var.region
  repository_id = "${local.name_prefix}-docker"
  description   = "Imagenes Docker staging R23 Frente E"
  format        = "DOCKER"
  labels        = local.common_labels

  cleanup_policies {
    id     = "keep-latest-10-only"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }

  cleanup_policies {
    id     = "delete-older-than-30d"
    action = "DELETE"
    condition {
      older_than = "2592000s" # 30 days
    }
  }

  depends_on = [google_project_service.required]
}

# ============================================================
# Service Accounts (mínimo privilegio)
# ============================================================
resource "google_service_account" "api" {
  project      = var.project_id
  account_id   = "${local.name_prefix}-api-sa"
  display_name = "Cloud Run API staging SA (R23)"
}

resource "google_service_account" "web" {
  project      = var.project_id
  account_id   = "${local.name_prefix}-web-sa"
  display_name = "Cloud Run Web staging SA (R23)"
}

# API SA: cloud sql client + secret manager accessor
resource "google_project_iam_member" "api_sa_cloudsql" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.api.email}"
}

resource "google_project_iam_member" "api_sa_secret_accessor" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.api.email}"
}

resource "google_project_iam_member" "api_sa_logs_writer" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.api.email}"
}

resource "google_project_iam_member" "web_sa_logs_writer" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.web.email}"
}

resource "google_project_iam_member" "web_sa_secret_accessor" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.web.email}"
}

# ============================================================
# Cloud SQL PostgreSQL 16 (db-f1-micro, private only)
# ============================================================
resource "random_password" "db_app_password" {
  length           = 32
  special          = true
  override_special = "!#%*+-=_"

  lifecycle {
    ignore_changes = all
  }
}

resource "google_sql_database_instance" "pg" {
  project          = var.project_id
  name             = "${local.name_prefix}-pg"
  region           = var.region
  database_version = "POSTGRES_16"

  # Staging: deletion_protection off para permitir terraform destroy limpio.
  deletion_protection = false

  settings {
    tier                  = var.sql_tier
    availability_type     = "ZONAL" # Opcion A: no HA
    disk_type             = "PD_SSD"
    disk_size             = var.sql_disk_size_gb
    disk_autoresize       = true
    disk_autoresize_limit = 30

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = false # Opcion A: PITR off
      start_time                     = "04:00"
      transaction_log_retention_days = 1 # minimo permitido
      backup_retention_settings {
        retained_backups = 1
        retention_unit   = "COUNT"
      }
      location = var.region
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
      value = "500"
    }

    database_flags {
      name  = "max_connections"
      value = "25"
    }

    database_flags {
      name  = "shared_preload_libraries"
      value = "pg_stat_statements"
    }

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.vpc.id
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    insights_config {
      query_insights_enabled  = true
      query_string_length     = 1024
      record_application_tags = false
      record_client_address   = false
    }

    user_labels = local.common_labels
  }

  depends_on = [
    google_project_service.required,
    google_service_networking_connection.psa,
  ]
}

resource "google_sql_database" "app" {
  project  = var.project_id
  name     = "shimano_vendedores"
  instance = google_sql_database_instance.pg.name
}

resource "google_sql_user" "app" {
  project  = var.project_id
  name     = "shimano_app"
  instance = google_sql_database_instance.pg.name
  type     = "BUILT_IN"
  password = random_password.db_app_password.result

  lifecycle {
    ignore_changes = [password]
  }
}

# ============================================================
# Secret Manager: DB_URL
# ============================================================
resource "google_secret_manager_secret" "db_url" {
  project   = var.project_id
  secret_id = "${local.name_prefix}-db-url"
  labels    = local.common_labels

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "db_url_v1" {
  secret = google_secret_manager_secret.db_url.id
  # Formato PG con unix socket Cloud SQL Proxy. Cloud Run inyecta via VPC privada.
  secret_data = "postgresql://shimano_app:${random_password.db_app_password.result}@${google_sql_database_instance.pg.private_ip_address}:5432/shimano_vendedores?sslmode=require"

  lifecycle {
    ignore_changes = [secret_data]
  }
}

# ============================================================
# Cloud Run API (Hono)
# ============================================================
resource "google_cloud_run_v2_service" "api" {
  project  = var.project_id
  name     = "${local.name_prefix}-api"
  location = var.region

  ingress = "INGRESS_TRAFFIC_ALL"
  labels  = local.common_labels

  template {
    labels = local.common_labels

    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    max_instance_request_concurrency = 80
    timeout                          = "60s"

    service_account = google_service_account.api.email

    vpc_access {
      connector = google_vpc_access_connector.connector.id
      egress    = "PRIVATE_RANGES_ONLY"
    }

    containers {
      image = var.cloud_run_api_image

      ports {
        container_port = 8787
      }

      resources {
        limits = {
          cpu    = var.cloud_run_api_cpu
          memory = var.cloud_run_api_memory
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      env {
        name  = "APP_ENV"
        value = var.env
      }

      env {
        name  = "API_PORT"
        value = "8787"
      }

      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_url.secret_id
            version = "latest"
          }
        }
      }

      startup_probe {
        http_get {
          path = "/api/health"
        }
        initial_delay_seconds = 5
        timeout_seconds       = 3
        period_seconds        = 10
        failure_threshold     = 3
      }

      liveness_probe {
        http_get {
          path = "/api/health"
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

  depends_on = [
    google_project_service.required,
    google_artifact_registry_repository.docker,
    google_secret_manager_secret_version.db_url_v1,
    google_vpc_access_connector.connector,
  ]
}

# ============================================================
# Cloud Run Web (Next.js)
# ============================================================
resource "google_cloud_run_v2_service" "web" {
  project  = var.project_id
  name     = "${local.name_prefix}-web"
  location = var.region

  ingress = "INGRESS_TRAFFIC_ALL"
  labels  = local.common_labels

  template {
    labels = local.common_labels

    scaling {
      min_instance_count = var.cloud_run_min_instances
      max_instance_count = var.cloud_run_max_instances
    }

    max_instance_request_concurrency = 80
    timeout                          = "60s"

    service_account = google_service_account.web.email

    containers {
      image = var.cloud_run_web_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = var.cloud_run_web_cpu
          memory = var.cloud_run_web_memory
        }
        cpu_idle          = true
        startup_cpu_boost = true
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

  depends_on = [
    google_project_service.required,
    google_cloud_run_v2_service.api,
  ]
}

# ============================================================
# IAM: allow all users to invoke staging (R23 §14.3: staging accesible)
# ============================================================
resource "google_cloud_run_v2_service_iam_member" "web_public" {
  project  = var.project_id
  location = google_cloud_run_v2_service.web.location
  name     = google_cloud_run_v2_service.web.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "api_invoker_web" {
  project  = var.project_id
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.web.email}"
}

# ============================================================
# Budget alert R23 §14.4
# ============================================================
resource "google_monitoring_notification_channel" "finops_email" {
  project      = var.project_id
  display_name = "FinOps staging R23 email"
  type         = "email"
  labels = {
    email_address = var.finops_alert_email
  }
  enabled = true
}

resource "google_billing_budget" "staging_budget" {
  billing_account = var.billing_account_id
  display_name    = "shimano-staging-budget-r23"

  budget_filter {
    projects = ["projects/${var.project_id}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.budget_amount_usd)
    }
  }

  threshold_rules {
    threshold_percent = 0.5
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 0.8
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.5
    spend_basis       = "CURRENT_SPEND"
  }

  all_updates_rule {
    monitoring_notification_channels = [
      google_monitoring_notification_channel.finops_email.id,
    ]
    disable_default_iam_recipients = false
  }

  depends_on = [google_project_service.required]
}

# ============================================================
# Logging retention bucket
# ============================================================
resource "google_logging_project_bucket_config" "staging_retention" {
  project        = var.project_id
  location       = "global"
  retention_days = var.logging_retention_days
  bucket_id      = "_Default"
}
