# R23 Frente E — Terraform staging outputs

output "cloud_run_api_url" {
  description = "URL Cloud Run API (Hono) staging."
  value       = google_cloud_run_v2_service.api.uri
}

output "cloud_run_web_url" {
  description = "URL Cloud Run Web (Next.js) staging."
  value       = google_cloud_run_v2_service.web.uri
}

output "cloud_sql_instance_name" {
  description = "Nombre instancia Cloud SQL."
  value       = google_sql_database_instance.pg.name
}

output "cloud_sql_connection_name" {
  description = "Connection name formato <proj>:<region>:<instance>."
  value       = google_sql_database_instance.pg.connection_name
}

output "cloud_sql_private_ip" {
  description = "IP privada Cloud SQL (solo accesible desde la VPC)."
  value       = google_sql_database_instance.pg.private_ip_address
  sensitive   = true
}

output "artifact_registry" {
  description = "URL del Artifact Registry Docker."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.docker.repository_id}"
}

output "service_account_api" {
  description = "Email SA del API."
  value       = google_service_account.api.email
}

output "service_account_web" {
  description = "Email SA del Web."
  value       = google_service_account.web.email
}

output "db_url_secret" {
  description = "Secret Manager id de la URL de DB. Cloud Run lee desde ahi."
  value       = google_secret_manager_secret.db_url.secret_id
}

output "vpc_connector_id" {
  description = "ID VPC connector para Cloud Run ↔ Cloud SQL."
  value       = google_vpc_access_connector.connector.id
}

output "estimated_monthly_usd" {
  description = "Estimacion mensual staging R23 Opcion A (us-central1)."
  value       = "~12.13 USD/mes (compute+storage+backups). Total con baseline historico: ~85.25 USD/mes. Budget target: ${var.budget_amount_usd} USD."
}
