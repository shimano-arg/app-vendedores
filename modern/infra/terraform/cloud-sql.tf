# ============================================================
# cloud-sql.tf — Cloud SQL R19 FinOps target ~USD 25-30/mes
#
# IMPORTANTE: NO ejecutar `terraform apply` desde este snippet.
# HCL referencial para revision arquitectonica R19 §13+§14.
# ============================================================

# Cloud SQL PostgreSQL 16 dimensionado para target ~USD 25-30/mes.
# - db-g1-small (1 vCPU share / 1.7 GB RAM) — DB size esperado ~5 GB
# - single-zone (DEC-02, SLA 99.5%) — NO regional HA
# - Backup daily 7d single-region (DEC-04) — NO multiregion
# - GMEK default (DEC-12) — NO CMEK
# - Public IP + Cloud SQL Auth (DEC-07 sin private IP default)

resource "google_sql_database_instance" "pg_r19" {
  project          = var.project_id
  name             = "${local.name_prefix}-pg-r19"
  region           = var.region # us-central1 (DEC-01)
  database_version = "POSTGRES_16"

  # Proteccion destruccion en prod/staging
  deletion_protection = var.env == "prod" || var.env == "staging"

  settings {
    tier              = "db-g1-small"   # 1 vCPU share / 1.7 GB RAM
    availability_type = "ZONAL"         # DEC-02 single-zone, NO HA
    disk_type         = "PD_SSD"
    disk_size         = 20              # 20 GB SSD
    disk_autoresize   = true
    disk_autoresize_limit = 50          # cap crecimiento 50 GB

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true  # DEC-04
      start_time                     = "04:00"
      transaction_log_retention_days = 7     # DEC-04 single-region 7d
      backup_retention_settings {
        retained_backups = 7                 # 7 daily backups
        retention_unit   = "COUNT"
      }
      location = var.region                   # DEC-04 single-region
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

    database_flags {
      name  = "max_connections"
      value = "100"
    }

    ip_configuration {
      ipv4_enabled = true   # DEC-07 sin private IP default
      ssl_mode     = "ENCRYPTED_ONLY"
      # authorized_networks vacio -> acceso solo via Cloud SQL Auth proxy
    }

    insights_config {
      query_insights_enabled  = true
      query_string_length     = 1024
      record_application_tags = false
      record_client_address   = false
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_sql_database" "app_r19" {
  project  = var.project_id
  name     = "shimano_vendedores_r19"
  instance = google_sql_database_instance.pg_r19.name
}

# IAM user para Cloud Run API (sin password, auth via service account).
resource "google_sql_user" "app_r19_iam" {
  project  = var.project_id
  name     = "${google_service_account.api_r19.email}"
  instance = google_sql_database_instance.pg_r19.name
  type     = "CLOUD_IAM_SERVICE_ACCOUNT"
}

# DB URL stored en Secret Manager (DEC-09)
resource "google_secret_manager_secret" "db_url_r19" {
  project   = var.project_id
  secret_id = "${local.name_prefix}-db-url"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}
