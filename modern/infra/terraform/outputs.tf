output "artifact_registry_repository" {
  description = "URL del repositorio Artifact Registry para docker push."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.docker.repository_id}"
}

output "cloud_run_api_url" {
  description = "URL publica del servicio Cloud Run API (Hono)."
  value       = google_cloud_run_v2_service.api.uri
}

output "cloud_run_web_url" {
  description = "URL publica del servicio Cloud Run Web (Next.js)."
  value       = google_cloud_run_v2_service.web.uri
}

output "cloud_sql_connection_name" {
  description = "Connection name para Cloud SQL Proxy. <project>:<region>:<instance>."
  value       = google_sql_database_instance.pg.connection_name
}

output "cloud_sql_private_ip" {
  description = "IP privada Cloud SQL (null hasta que la VPC privada este seteada)."
  value       = google_sql_database_instance.pg.private_ip_address
}

output "estimated_monthly_usd" {
  description = "Estimacion sin compromiso. Revalidar con calculadora GCP antes de apply."
  value = {
    dev     = 12
    test    = 14
    staging = 80
    prod    = 295
  }[var.env]
}
