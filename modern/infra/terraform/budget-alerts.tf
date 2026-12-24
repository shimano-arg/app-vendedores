# ============================================================
# budget-alerts.tf — Budget alerts R19 (DEC-13)
#
# IMPORTANTE: NO ejecutar `terraform apply` desde este snippet.
# HCL referencial para revision arquitectonica R19 §13+§14.
#
# DEC-13: alertas USD 100 soft + USD 150 hard, sin corte duro.
# No se configura `disable_default_iam_recipients=true` ni
# `all_updates_rule` con `shutdown` — es solo notificacion.
# ============================================================

# Supuestos: billing_account_id viene de var.
# Pub/Sub topic opcional para webhook a Slack / WhatsApp (DEC-13).

resource "google_monitoring_notification_channel" "finops_email" {
  project      = var.project_id
  display_name = "FinOps R19 email alerts"
  type         = "email"
  labels = {
    email_address = var.finops_alert_email # provisto en tfvars, no hardcode
  }

  enabled = true
}

resource "google_billing_budget" "r19_monthly" {
  billing_account = var.billing_account_id
  display_name    = "R19 FinOps monthly budget (target USD ~100)"

  budget_filter {
    projects = ["projects/${var.project_id}"]
    # Incluye todo el proyecto (BQ + CFs + Firestore + CRs + SQL + Storage + ...)
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = "100" # Target base
    }
  }

  # DEC-13: alertas en 100% soft + 150% hard (NO corte duro).
  # Cada threshold dispara notificacion a canal email + pub/sub webhook.
  threshold_rules {
    threshold_percent = 0.5   # USD 50 — primer aviso temprano
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.0   # USD 100 SOFT (DEC-13)
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.25  # USD 125 — advertencia intermedia
    spend_basis       = "CURRENT_SPEND"
  }

  threshold_rules {
    threshold_percent = 1.5   # USD 150 HARD (DEC-13) — solo notifica, NO corta
    spend_basis       = "CURRENT_SPEND"
  }

  all_updates_rule {
    monitoring_notification_channels = [
      google_monitoring_notification_channel.finops_email.id,
    ]
    disable_default_iam_recipients = false
    # NO se configura `pubsub_topic` con auto-shutdown — DEC-13 sin cap duro
  }
}

# Variables asumidas (declaradas en variables.tf):
# - var.billing_account_id (string, requerido)
# - var.finops_alert_email (string, requerido)
