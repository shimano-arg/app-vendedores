# ============================================================
# cloud-run-web.tf — Cloud Run Web (Next.js 16) R19 FinOps target ~USD 100/mes
#
# IMPORTANTE: NO ejecutar `terraform apply` desde este snippet.
# HCL referencial para revision arquitectonica R19 §13+§14.
# ============================================================

# Cloud Run Web dimensionado para target ~USD 8-12/mes.
# - min_instances = 0 (DEC-05)
# - concurrency = 80 (DEC-06)
# - CPU 1 vCPU / 1 GB (Next.js standalone)
# - single-zone (DEC-02, SLA 99.5%)
# - Sin Cloudflare (DEC-03) — Cloud Run TLS nativo

resource "google_cloud_run_v2_service" "web_r19" {
  project  = var.project_id
  name     = "${local.name_prefix}-web-r19"
  location = var.region # us-central1 (DEC-01)

  ingress = "INGRESS_TRAFFIC_ALL"

  template {
    scaling {
      min_instance_count = 0  # DEC-05 min=0
      max_instance_count = 10 # Pico ~50 req/s con concurrency 80
    }

    # Cloud Run default: CPU 60% target, concurrency 80 (DEC-06)
    max_instance_request_concurrency = 80

    service_account = google_service_account.web_r19.email

    containers {
      image = var.cloud_run_web_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = "1000m"   # 1 vCPU
          memory = "1024Mi"  # Next.js standalone ~400 MB + cache
        }
        cpu_idle          = true
        startup_cpu_boost = true # Mitigacion cold start Next.js ~5s
      }

      env {
        name  = "NEXT_PUBLIC_APP_ENV"
        value = var.env
      }

      env {
        name  = "NEXT_PUBLIC_API_BASE_URL"
        value = google_cloud_run_v2_service.api_r19.uri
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

  depends_on = [google_project_service.required, google_cloud_run_v2_service.api_r19]
}

resource "google_service_account" "web_r19" {
  project      = var.project_id
  account_id   = "${local.name_prefix}-web-r19"
  display_name = "Cloud Run Web R19 (Next.js)"
}

# IAM: publico en front (DEC-03 sin Cloudflare — TLS Cloud Run nativo).
# Produccion podra agregar IAP si se requiere SSO interno.
resource "google_cloud_run_v2_service_iam_member" "web_r19_public" {
  project  = var.project_id
  location = google_cloud_run_v2_service.web_r19.location
  name     = google_cloud_run_v2_service.web_r19.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
