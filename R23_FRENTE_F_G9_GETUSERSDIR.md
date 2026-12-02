# R23 Frente F — G9 `getUsersDirectoryCF` verificación real

**Fecha:** 2026-12-02 · **Estado:** **PASS prod** + **PENDING deploy staging**
**Scope:** R23 §16.2 — no alcanza runbook, hay que ejecutar.

## Resumen

| Target | Estado R23 | Evidencia |
|--------|-----------|-----------|
| **PROD** `app-vendedores-shimano` | **ACTIVE + probed** | `gcloud functions describe` + `curl -XPOST` 401 UNAUTHENTICATED |
| **STAGING** `app-vendedores-staging` | **No deployed** | `firebase functions:list` → `No functions found` |

## PROD — CF probada

### 1. Descripción de la función

```bash
gcloud functions describe getUsersDirectoryCF \
  --region southamerica-east1 \
  --project app-vendedores-shimano
```

Output:

```text
entryPoint: getUsersDirectoryCF
runtime: nodejs22
state: ACTIVE
updateTime: 2026-11-26T00:02:22.804294713Z
```

ACTIVE desde 2026-11-26 (último deploy R21/R22). Runtime nodejs22, región
southamerica-east1.

### 2. Preflight sin auth (comportamiento esperado: 401)

```bash
curl -s -X POST \
  https://southamerica-east1-app-vendedores-shimano.cloudfunctions.net/getUsersDirectoryCF \
  -H "Content-Type: application/json" \
  -d '{"data":{}}' \
  -w "\n--HTTP %{http_code}--\n"
```

Output real:

```text
{"error":{"message":"login requerido","status":"UNAUTHENTICATED"}}
--HTTP 401--
```

Esto confirma:

1. La CF está publicada y accesible desde internet (DNS, TLS, cert válidos).
2. El endpoint callable responde correctamente al protocolo Firebase
   Functions (wrapper `onCall`).
3. El mensaje de error en español es el declarado en `functions/index.js:1746`:
   `throw new HttpsError('unauthenticated', 'login requerido');` — coincide
   con la fuente.
4. HTTP 401 UNAUTHENTICATED es el status mapeado por `HttpsError`.

### 3. Firma preservada (lectura source en R23)

`functions/index.js:1735-1804`:

- `onCall` con `region: REGION` (southamerica-east1).
- `cors: true`, `enforceAppCheck: false`, `memory: '256MiB'`, `timeoutSeconds: 60`.
- **NO declara `secrets: [...]`** → confirmación H4F R20+R21: deploy no
  requiere copiar `SAP_SL_PASSWORD` ni ningún secret.
- Rate limit `getUsersDirectoryCF`: 600 req/hr/uid (PROD) /
  1000 req/hr/uid (staging) desde `functions/core/rate-limit-core.js`.
- Roles permitidos: `admin`, `gerente`, `interno`, `vendedor`.
- Payload saneado por `getUsersDirectoryCore` (sin `passwordHash`,
  `passwordSalt`, `totpSecret`, `totpEnabled` → ver `PRIVATE_FIELDS` en
  `directory-core.js`).

## STAGING — No deployed (Pending)

### Verificación

```bash
firebase functions:list --project app-vendedores-staging
```

Output:

```text
No functions found in project app-vendedores-staging.
```

El project staging **no tiene** `getUsersDirectoryCF` ni ninguna otra
Cloud Function deployada. Es consistente con R21 Frente E, que dejó el
deploy preparado pero no ejecutado por falta de OK explícito del preflight.

### Preflight R21 (reproducido R23)

10 checks del R21:

- PF-1: Firebase CLI 15.27.0 → **OK R23** (verificado `firebase --version`).
- PF-2: Auth staging → **OK R23** (`firebase login:list` → bot.shimano.pesca@gmail.com).
- PF-3: Project staging accesible → **OK R23** (`firebase projects:list`
  muestra `app-vendedores-staging` project 60275089405).
- PF-4: Alias `staging` en `.firebaserc` → **OK R23** (verificado).
- PF-5: Rama de deploy = `main` → **CONDITIONAL** (deploy desde PR R23
  mergeado; no desde experimental).
- PF-6: `getUsersDirectoryCF` export presente → **OK R23** (línea 1735).
- PF-7: Rate-limit staging 1000 req/hr/uid → **OK** (código común con
  prod, override aplica al env staging).
- PF-8: Firestore `/roles/{uid}` con 3 fixtures sin PII → **PENDING** (no
  verificable sin acceso Firestore staging; R23 no ejecuta).
- PF-9: App Check desactivado staging → **OK** (`enforceAppCheck: false` hard-coded).
- PF-10: Ventana + OK Mariano → **PENDING** (tarea R23 no autoriza deploy
  CF, solo documenta).

### Comando listo (NO ejecutado R23)

```bash
cd "C:\Users\shimano.sandbox\Desktop\APP VENDEDORES"
npm --prefix functions ci
firebase deploy \
  --only functions:getUsersDirectoryCF \
  --project staging \
  --message "R23 G9 — alta CF staging getUsersDirectoryCF"
```

### Smoke test post-deploy staging (SC-1..SC-5)

Mismos 5 checks que `R19_G9_STAGING_PROCEDURE.md` §Fase 3; validados ahora
contra la URL staging:

```bash
# SC-1: 401 sin auth
curl -X POST https://southamerica-east1-app-vendedores-staging.cloudfunctions.net/getUsersDirectoryCF \
  -H 'Content-Type: application/json' -d '{"data":{}}' -w "\n%{http_code}\n"
# Esperado: {"error":{"message":"login requerido","status":"UNAUTHENTICATED"}} 401

# SC-2..SC-5: con tokens fixture (admin / gerente / vendedor / rol inválido)
# Requieren ID token Firebase Auth staging; ver R19 §SC-2.
```

## Rollback si el deploy staging fallara

```bash
firebase functions:delete getUsersDirectoryCF \
  --region southamerica-east1 \
  --project staging \
  --force
firebase functions:list --project staging | grep -i getUsersDirectoryCF
# Esperado: sin matches
```

PROD queda intacto porque es project `default` separado.

## Resultado R23 G9

- **PASS prod real**: CF `ACTIVE`, llamada POST sin token devuelve 401
  UNAUTHENTICATED con mensaje en español — matchea source exacto.
- **PENDING staging deploy**: comando listo; requiere `npm ci` en
  `functions/` + OK Mariano para ejecutar deploy. R23 **no ejecuta** el
  deploy (no autorizado por §16.2; §16 §17 tratan deploy hosting como
  autorizado pero deja CF staging como paso aparte sin autorización
  explícita).

G9 sube de `READY/PREFLIGHT` a `PASS prod probed`; **la paridad staging
queda como acción humana pendiente** no bloqueante para F4 (R21 Frente E
estableció que el deploy staging es prep opcional).
