# ============================================================
# cloud-run-api.tf — Cloud Run API (Hono) R19 FinOps target ~USD 100/mes
#
# IMPORTANTE: NO ejecutar `terraform apply` desde este snippet.
# HCL referencial para revision arquitectonica R19 §13+§14.
# Reemplaza config R18 con ajustes finales DEC-01..15.
# ============================================================

# Cloud Run API dimensionado para target ~USD 10-15/mes.
# - min_instances = 0 (DEC-05)
# - concurrency = 80 (DEC-06)
# - CPU 1 vCPU / 512 MB (api Hono stateless)
# - single-zone (DEC-02, SLA 99.5%)

resource "google_cloud_run_v2_service" "api_r19" {
  project  = var.project_id
  name     = "${local.name_prefix}-api-r19"
  location = var.region # us-central1 (DEC-01)

  ingress = "INGRESS_TRAFFIC_ALL" # DEC-07 sin private IP default

  template {
    scaling {
      min_instance_count = 0  # DEC-05 min=0
      max_instance_count = 15 # Pico ~100 req/s con concurrency 80
    }

    # Cloud Run default: CPU 60% target, concurrency 80 (DEC-06)
    max_instance_request_concurrency = 80

    service_account = google_service_account.api_r19.email

    containers {
      image = var.cloud_run_api_image

      ports {
        container_port = 8787
      }

      resources {
        limits = {
          cpu    = "1000m"  # 1 vCPU
          memory = "512Mi"  # Hono stateless, baja huella
        }
        cpu_idle          = true  # Scale CPU to 0 idle (reduce costo)
        startup_cpu_boost = true  # Mitigacion cold start
      }

      env {
        name  = "APP_ENV"
        value = var.env
      }

      env {
        name  = "API_PORT"
        value = "8787"
      }

      # DATABASE_URL via Secret Manager (DEC-09)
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
        initial_delay_seconds = 3
        timeout_seconds       = 3
        period_seconds        = 5
        failure_threshold     = 5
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

  depends_on = [google_project_service.required]
}

resource "google_service_account" "api_r19" {
  project      = var.project_id
  account_id   = "${local.name_prefix}-api-r19"
  display_name = "Cloud Run API R19 (Hono)"
}

# IAM: permitir invocacion desde web Cloud Run.
# Prod podra agregar Cloud Armor / IAP en front.
resource "google_cloud_run_v2_service_iam_member" "api_r19_invoker_web" {
  project  = var.project_id
  location = google_cloud_run_v2_service.api_r19.location
  name     = google_cloud_run_v2_service.api_r19.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.web_r19.email}"
}
