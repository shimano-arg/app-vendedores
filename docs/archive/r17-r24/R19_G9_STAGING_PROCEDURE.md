# R19 G9 — Procedimiento Deploy `getUsersDirectoryCF` a Staging

**Fecha:** 2026-12-01
**Frente:** R19 Frente E §2
**Estado:** DOCUMENTADO — NO ejecutado (requiere autorización explícita)
**Gate G9 precedente:** R18 marca `getUsersDirectoryCF` PROD-only; staging ausente.

---

## Alcance

Habilitar `getUsersDirectoryCF` en el proyecto Firebase **staging** para
permitir E2E Playwright y canary pre-PROD sin tocar PROD. Alcanza:

- Alta site Firebase Hosting `app-legacy-staging` si no existe.
- Deploy de la Cloud Function `getUsersDirectoryCF` con flavor `staging`
  (env var `FUNCTIONS_ENV=staging`).
- Smoke test con token test-user generado por el equipo.
- Rollback documentado paso a paso.

**Excluido:**
- Deploy real (ejecución requiere OK de Mariano + Owner del proyecto staging).
- Alta de usuarios reales en Firestore staging.
- Modificaciones a PROD.

---

## Pre-flight Checklist (10 items)

Antes de disparar cualquier comando contra staging, el responsable debe
confirmar:

- [ ] **PF-1** Firebase CLI `>= 15.27.0` instalado (`firebase --version`).
- [ ] **PF-2** Autenticado en una cuenta con rol `Cloud Functions Admin` en
  el proyecto staging (`firebase login:list`).
- [ ] **PF-3** Proyecto staging listado y accesible
  (`firebase projects:list | grep staging`).
- [ ] **PF-4** `.firebaserc` contiene alias `staging` → `<project-id-staging>`.
  Si falta: agregar y commitear en una rama separada, NO en `main`.
- [ ] **PF-5** Rama de deploy: `main` actualizado o rama de corte explícita.
  NO deploy desde rama experimental.
- [ ] **PF-6** `functions/index.js` export `getUsersDirectoryCF` presente y
  typecheck OK (`npm --prefix functions run lint`).
- [ ] **PF-7** Rate-limit staging definido: `1000 req/hr/uid` (más holgado
  que PROD = 600) — ya codificado en función.
- [ ] **PF-8** Firestore staging con colección `/roles/{uid}` seedada con
  al menos 3 usuarios de prueba (admin, gerente, vendedor) — fixtures
  únicamente, sin PII real.
- [ ] **PF-9** App Check desactivado en staging (`enforceAppCheck: false`) o
  tokens de debug habilitados.
- [ ] **PF-10** Ventana de deploy comunicada en el canal interno y Mariano
  dio OK explícito en la tarea actual.

**Si cualquier PF-x es NO: detenerse y pedir autorización.**

---

## Fase 1 — Alta del Site de Hosting Staging

**Precondición:** PF-1..PF-5 marcados.
**Punto de no retorno:** NO (idempotente, revertible).
**Tiempo estimado:** 2 min.

```bash
# S1 — Verificar si ya existe
firebase hosting:sites:list --project staging | grep app-legacy-staging

# S2 — Si NO existe, crear
firebase hosting:sites:create app-legacy-staging --project staging
# Output esperado:
#   Site "app-legacy-staging" created successfully
#   Web address: https://app-legacy-staging.web.app

# S3 — Registrar target en .firebaserc (si falta)
firebase target:apply hosting app-legacy app-legacy-staging --project staging
```

**Rollback S1-S3:**

```bash
# Borrar site si se creó por error (destructivo — solo en staging)
firebase hosting:sites:delete app-legacy-staging --project staging --force
```

---

## Fase 2 — Deploy `getUsersDirectoryCF` con Flavor Staging

**Precondición:** Fase 1 OK + PF-6..PF-10.
**Punto de no retorno:** NO (la CF staging es nueva; no reemplaza una existente productiva).
**Tiempo estimado:** 5-8 min (cold start de deploy).

```bash
# S4 — Configurar env vars de staging
firebase functions:config:set app.env="staging" --project staging
# Alternativa recomendada (CF 2nd gen): variables de entorno via Secret Manager
#   o `--set-env-vars FUNCTIONS_ENV=staging` al deploy

# S5 — Deploy SOLO la CF relevante (NUNCA generic `firebase deploy`)
firebase deploy \
  --only functions:getUsersDirectoryCF \
  --project staging \
  --message "R19 G9 — alta CF staging getUsersDirectoryCF"

# Output esperado:
#   ✔ functions[southamerica-east1-getUsersDirectoryCF] Successful deploy.
#   Function URL (getUsersDirectoryCF(southamerica-east1)): https://<region>-<project>.cloudfunctions.net/getUsersDirectoryCF
```

**Rollback S4-S5:**

```bash
# S5-R — Eliminar la CF staging si el deploy quedó corrupto
firebase functions:delete getUsersDirectoryCF \
  --region southamerica-east1 \
  --project staging \
  --force
# Confirmar borrado:
firebase functions:list --project staging | grep getUsersDirectoryCF
# Esperado: sin matches.
```

---

## Fase 3 — Smoke Test con Token de Prueba

**Precondición:** Fase 2 OK.
**Punto de no retorno:** NO (solo lectura).
**Tiempo estimado:** 3 min.

```bash
# S6 — Obtener token test-user desde una cuenta semilla staging
# El responsable genera un ID token de un usuario fixture con rol admin
# (NO adjuntar el token a este documento ni a logs).

# S7 — Invocar CF httpsCallable
# Via curl (con un body estilo httpsCallable: {"data": {}}):
curl -X POST \
  -H "Authorization: Bearer <STAGING_ID_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"data": {}}' \
  "https://southamerica-east1-<project-staging>.cloudfunctions.net/getUsersDirectoryCF"

# Esperado:
#   HTTP/2 200
#   {"result":{"users":[{"uid":"...","displayName":"...","role":"admin","areas":[...]}, ...]}}
# El array debe tener >= 3 entries (los fixtures sembrados en PF-8).
# NO debe aparecer el campo `email` crudo si la CF proyecta solo displayName/role/areas.
```

**Smoke checks (manuales):**

- [ ] **SC-1** HTTP 200 (no 401/403/500).
- [ ] **SC-2** Response contiene `users: [...]` con N >= 3.
- [ ] **SC-3** Cada user expone únicamente: `uid`, `displayName`, `role`, `areas`.
  Ningún secret (token, hash, SAP password).
- [ ] **SC-4** Repetir S7 600 veces en una hora NO dispara rate-limit
  (threshold staging = 1000 req/hr/uid).
- [ ] **SC-5** Con un token de rol `cliente` (sin permiso) → 403.

Si cualquier SC-x falla: ejecutar **S5-R** y abrir issue antes de retry.

---

## Fase 4 — Registro Post-deploy

**Precondición:** Fase 3 OK.
**Tiempo estimado:** 2 min.

```bash
# S8 — Documentar deploy en el changelog del repo
#   (en un commit separado, NO cambios de código)
cat >> R19_G9_STAGING_DEPLOY_LOG.md <<'EOF'
## Deploy <YYYY-MM-DD HH:MMZ>
- Operador: <handle>
- Project: <project-id-staging>
- Build sha: <git rev-parse --short HEAD>
- Smoke: SC-1..SC-5 OK
EOF

# S9 — Verificar rate-limit effective via Firestore counter
#   (consola Firebase staging → Firestore → coleccion rate_limits)
# NO ejecutar escrituras manuales.
```

---

## Rollback Global (ETA < 10 min)

Escenario: horas tras S5, aparece regresión.

```bash
# R1 — Eliminar CF staging
firebase functions:delete getUsersDirectoryCF \
  --region southamerica-east1 \
  --project staging \
  --force

# R2 — Confirmar borrado
firebase functions:list --project staging | grep getUsersDirectoryCF
# Esperado: sin matches

# R3 — Comunicar rollback al equipo en el canal autorizado
# Template: "R19 G9 staging revertido por <razon>. CF no disponible hasta nuevo deploy."

# R4 — Agregar linea al changelog documentando el rollback
```

**Note:** PROD queda intacto; no hay ramificación vs. staging.

---

## Validación Firebase CLI 15.27.0

Comandos usados en este runbook (verificados en `firebase --help`):

| Comando | Disponible en 15.27.0 | Fuente |
|--------|------------------------|--------|
| `firebase hosting:sites:list` | Sí | `firebase hosting:sites:list --help` |
| `firebase hosting:sites:create <site>` | Sí | ídem |
| `firebase hosting:sites:delete <site>` | Sí | ídem |
| `firebase target:apply hosting <target> <site>` | Sí | ídem |
| `firebase deploy --only functions:<name>` | Sí | ídem |
| `firebase functions:list` | Sí | ídem |
| `firebase functions:delete <name> --region <r>` | Sí | ídem |
| `firebase functions:config:set` | Sí (deprecating warn en >14, aún soportado) | ídem |
| `firebase projects:list` | Sí | ídem |

---

## Checklist Cierre G9

- [ ] Fase 1 completa (site staging creado o verificado).
- [ ] Fase 2 completa (CF deployed sin errores).
- [ ] Fase 3 completa (SC-1..SC-5 OK).
- [ ] Fase 4 completa (log entry commiteado).
- [ ] Mariano notificado del nuevo recurso staging.
- [ ] Monitor de costo configurado (ver FinOps).

---

## FinOps

- CF invocations staging estimadas: ~100 req/suite E2E * 10 corridas/día =
  1000/día → ~30 000/mes. Dentro del free tier de Cloud Functions 2nd gen
  (2M invocations/mes).
- Hosting staging: < 1 GB egress/mes. Free tier.
- **Presupuesto staging adicional:** USD 0 (free tier).

---

**Versión:** 1.0 (2026-12-01, R19 §12)
**Autor:** R19 Frente E
**Status:** READY FOR AUTORIZACION — NO EJECUTADO
