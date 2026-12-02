# R23 Frente F — Configuraciones Firebase (authorized domains + reCAPTCHA + Maps + App Check + CORS)

**Fecha:** 2026-12-02 · **Scope:** R23 §16.3 — "agregar sin eliminar".

## Principio rector

NO debilitar controles para que el dominio nuevo funcione. Para cada
superficie, se verifica si el dominio nuevo
(`<PROJECT_PROD>.web.app`) ya está autorizado. Si lo está, no se
toca. Si no, se **agrega** sin remover los existentes.

## 1. Firebase Auth — Authorized Domains

### Estado PROD

Comando:

```bash
TOKEN=$(gcloud auth print-access-token)
curl -s -H "Authorization: Bearer $TOKEN" \
  -H "X-Goog-User-Project: <PROJECT_PROD>" \
  "https://identitytoolkit.googleapis.com/admin/v2/projects/<PROJECT_PROD>/config"
```

Output extraído:

```json
{
  "authorizedDomains": [
    "<PROJECT_PROD>.firebaseapp.com",
    "<PROJECT_PROD>.web.app",
    "shimano-arg.github.io"
  ]
}
```

**Resultado: SIN CAMBIO REQUERIDO.**

- `<PROJECT_PROD>.web.app` ya está presente.
- `shimano-arg.github.io` (GitHub Pages) también está → se preserva durante
  la transición R23 §16.4.
- `<PROJECT_PROD>.firebaseapp.com` (callback OAuth) presente.

### Estado STAGING

```json
{
  "authorizedDomains": [
    "localhost",
    "app-vendedores-staging.firebaseapp.com",
    "app-vendedores-staging.web.app"
  ]
}
```

Consistente con el project staging. Sin cambios.

## 2. reCAPTCHA v3 (App Check / phone auth)

### Estado PROD

El project tiene MFA DISABLED (`"mfa.state": "DISABLED"`) y no configuró
phone auth. La API key del cliente web es una Browser key
`<REDACTED-R23-ROTATED-2026-12-02>` (auto-creada por Firebase).

<!--
  Key rotada por Mariano el 2026-12-02 tras alerta R23 Frente G (doc-safety
  detectó que el valor original — pre-rotación — había quedado versionado en
  este .md con prefijo del tipo access-token). Esa era la key pre-rotación
  y NO debe reutilizarse. El valor productivo actual vive únicamente en la
  Console de Firebase / Secret Manager, sin reflejarse en documentación.
-->

La CF `getUsersDirectoryCF` declara `enforceAppCheck: false` (línea 1739 de
`functions/index.js`), consistente con la postura R21 §SecAudit run-1 que
rolleó App Check prod OFF por bug en reCAPTCHA v3 throttle.

**Resultado: SIN CAMBIO REQUERIDO.** El dominio nuevo no activa App Check
porque la política PROD sigue siendo OFF. Si en el futuro se habilita, el
dominio `<PROJECT_PROD>.web.app` ya está en authorizedDomains y
heredará la configuración.

## 3. Google Maps API key (HTTP referrers)

### Inventario de API keys

```bash
gcloud services api-keys list --project=<PROJECT_PROD>
```

Output: 1 sola key de browser (auto-creada por Firebase):

| UID | Display Name | API targets | Allowed referrers |
|-----|--------------|-------------|-------------------|
| `83d438b8-773d-4a19-a2ea-d6ea1a27a715` | "Browser key (auto created by Firebase)" | `firestore`, `firebaseinstallations`, `identitytoolkit`, `securetoken`, `geocoding-backend`, `fpnv` | **[] (sin restricción)** |

Nota: Google Maps JS API consume `geocoding-backend.googleapis.com` que ya
está en los apiTargets de esta misma key.

### Google Maps apiKey adicional

`index.html:12682` lee `app_config/google_maps.apiKey` de Firestore (ver
project reference `project_google_maps_key_posture`). Esta key puede ser:

- La misma key (ver §2; redacted post-rotación 2026-12-02) reutilizada; sin referrer, sin cambios.
- Una key distinta no inventariada por `gcloud services api-keys list` (no
  aparece). En ese caso el restrictivo humano debe hacer **Google Cloud
  Console → APIs & Services → Credentials** y verificar que:
    - `*.shimano-arg.github.io/*` esté presente (GitHub Pages — mantener).
    - **Agregar** `*.<PROJECT_PROD>.web.app/*` y
      `*.<PROJECT_PROD>.firebaseapp.com/*` si faltan.
    - **NO** quitar ninguno de los dos anteriores.

**Resultado R23:** la única key gestionada por gcloud no tiene referrer
restrictions → el dominio nuevo funciona sin cambio. Para la key custom
Maps (si existe separada), **acción humana pendiente**:

```text
Console → GCP <PROJECT_PROD> → APIs & Services → Credentials
→ seleccionar key Maps → Application restrictions → HTTP referrers (web sites)
→ agregar (NO eliminar):
   https://<PROJECT_PROD>.web.app/*
   https://<PROJECT_PROD>.firebaseapp.com/*
```

## 4. App Check debug tokens

PROD: App Check desactivado (ver §2). No se registran debug tokens para
dominio nuevo porque no hay enforcement activo.

STAGING: también desactivado (`enforceAppCheck: false` en todos los
callables críticos). Sin cambios.

Si se activase App Check en una iteración futura (post-F4 operativo), los
pasos para el dominio nuevo son los documentados en
`R15_FRENTE_H_APP_CHECK.md` §H2 (no se re-ejecutan en R23 porque está OFF).

## 5. CORS en Cloud Functions callable

`getUsersDirectoryCF` tiene `cors: true` (línea 1738 del source).

Firebase Functions v2 con `cors: true` responde con
`Access-Control-Allow-Origin: *` (permisivo). No se requiere allowlist
explícita por dominio. El dominio nuevo
`<PROJECT_PROD>.web.app` funcionará sin cambio.

Alternativa más estricta (para iteración futura):

```javascript
export const getUsersDirectoryCF = onCall(
  {
    cors: [
      'https://<PROJECT_PROD>.web.app',
      'https://shimano-arg.github.io',
      'https://<PROJECT_PROD>.firebaseapp.com',
    ],
    // ...
  }, ...);
```

**R23 NO modifica** este campo — mantener `cors: true` evita ensanchar el
PR Frente F y no bloquea el deploy paralelo.

## 6. Hosting headers (firebase.json)

Ver `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md` §Diff. El nuevo target
`<PROJECT_PROD>` tiene:

- `/sw.js` + `/index.html` → `Cache-Control: no-cache, no-store, must-revalidate`.
- Assets estáticos (`.js`, `.css`, `.png`, ...) → `Cache-Control: public, max-age=3600, must-revalidate`.
- **Todos los paths** → `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.

Esto **endurece** el dominio nuevo respecto del baseline Firebase Hosting
default (que ya envía HSTS pero no XCTO/XFO/RP). GitHub Pages seguirá
siendo servido por GitHub (HSTS incluido por defecto).

## 7. Service Worker (`sw.js`) — compatibilidad cross-domain

`_site/sw.js` (generado por `scripts/pages/build-pages-site.mjs`) cachea
los assets listados en `REQUIRED_FILES` por rutas relativas (ej.
`./app.bundle.js`). Al servirse desde un nuevo dominio, el cache store es
distinto (el scope del SW es el origin completo), por lo que no hay cross-
contamination con el SW de GitHub Pages ni con el de `app-legacy-staging`.

**Acción:** sin cambios de código. El SW arranca limpio en el nuevo origin.
La versión cache bust ya se gestiona por `bumpear APP_VERSION/CACHE_VERSION`
(feedback `feedback_app_vendedores.md`) cuando se cambie el bundle; para la
publicación paralela R23 no hace falta nuevo bump porque el bundle es el
mismo que ya está en GH Pages.

## Checklist de "agregar sin eliminar"

- [x] Firebase Auth authorizedDomains: `<PROJECT_PROD>.web.app` ya
      presente + `shimano-arg.github.io` **preservado**.
- [x] API keys browser: sin referrer restrictions → funciona sin cambio.
- [ ] Google Maps API key custom (si separada): **acción humana** —
      agregar `*.<PROJECT_PROD>.web.app/*` sin tocar GH Pages.
- [x] App Check PROD/staging: ambos OFF; sin cambio.
- [x] CORS CF: `cors: true` (permisivo); sin cambio.
- [x] Hosting headers nuevo target: endurecidos (HSTS/XCTO/XFO/RP) + cache
      tunado.
- [x] Service Worker: scope por origin → convive con GH Pages y staging.

**Ninguna acción R23 debilita controles**; los cambios son suma (nuevo
target hosting con headers más fuertes) o no-op (dominio ya autorizado).
