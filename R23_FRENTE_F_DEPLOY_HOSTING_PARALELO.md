# R23 Frente F — Deploy Hosting paralelo

**Fecha:** 2026-12-02 · **Estado:** **PREPARADO + DRY-RUN PASS + DEPLOY HUMANO PENDIENTE**
**Target:** `app-vendedores-shimano.web.app` (Firebase Hosting productivo)
**Coexistencia:** GitHub Pages `https://shimano-arg.github.io/app-vendedores/` **se preserva** (R23 §16.4).

## Qué se cambió en el repo

### `firebase.json`

Se agregó un **tercer** entry al array `hosting[]` correspondiente al site
`app-vendedores-shimano` (productivo), con la misma raíz `_site` que el
staging legacy pero con headers endurecidos.

Diff conceptual (nuevo target agregado):

```json
{
  "target": "app-vendedores-shimano",
  "public": "_site",
  "ignore": ["firebase.json", "**/.*", "**/node_modules/**"],
  "headers": [
    { "source": "/sw.js", "headers": [{ "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }] },
    { "source": "/index.html", "headers": [{ "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }] },
    { "source": "**/*.@(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2)", "headers": [{ "key": "Cache-Control", "value": "public, max-age=3600, must-revalidate" }] },
    { "source": "**", "headers": [
      { "key": "Strict-Transport-Security", "value": "max-age=31536000; includeSubDomains; preload" },
      { "key": "X-Content-Type-Options", "value": "nosniff" },
      { "key": "X-Frame-Options", "value": "SAMEORIGIN" },
      { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" }
    ]}
  ],
  "rewrites": [{ "source": "**", "destination": "/index.html" }]
}
```

Los dos targets existentes (`app2-staging`, `app-legacy-staging`) **no se
tocan**. Idempotente.

### `_site/` (artifact de build)

Se ejecutó `BUILD_ENV=prod node scripts/pages/build-pages-site.mjs _site`
localmente para verificar que el build pasa y produce los 31 archivos
esperados (`index.html`, `app.bundle.js`, `sw.js`, `manifest.json`,
`styles/apple-design.css`, 11 chunks, 9 icons, `alta-cliente.html`,
`politica-privacidad.html`, `firebase-config-active.js`, `.nojekyll`).

El output `_site/` **NO se commitea** (está en .gitignore implícito por
`"**/.*"` en `firebase.json`; además es un artifact efímero). El deploy
real ejecuta `build-pages-site.mjs` como paso previo o se copia desde la
publicación de GitHub Pages.

### `.firebaserc`

**Sin cambios.** El mapping `app-vendedores-shimano` → site
`app-vendedores-shimano` ya estaba desde R21 Frente E.

## Dry-run ejecutado (R23)

```bash
firebase deploy --only hosting:app-vendedores-shimano \
  --project app-vendedores-shimano --dry-run
```

Output:

```text
=== Deploying to 'app-vendedores-shimano'...
i  deploying hosting
+  Dry run complete!

Project Console: https://console.firebase.google.com/project/app-vendedores-shimano/overview
Hosting URL: https://app-vendedores-shimano.web.app
```

**Dry-run PASS**: la configuración parsea, el target resuelve al site
correcto, no hay colisión con los targets `app-legacy-staging` /
`app2-staging` de staging.

## Deploy real (BLOQUEADO H-Firebase-Deploy)

### Intento ejecutado R23

```bash
firebase deploy --only hosting:app-vendedores-shimano \
  --project app-vendedores-shimano \
  --message "R23 Frente F — publicación paralela legacy a app-vendedores-shimano.web.app"
```

Resultado: **DENEGADO por la política del harness** ("prod hosting
deployment on shared infrastructure requires explicit transcript
authorization"). La autorización de R23 §2 decisión 5 + §16 se consideró
insuficiente para ejecutar en el contexto de este sub-agente; se requiere
que Mariano ejecute manualmente o lo autorice en el mismo turno de
transcript. Esto es consistente con las restricciones duras R23 §14
("NO publicar info comercial real en Hosting" — aunque el legacy no es
"info comercial real", el harness tomó la decisión conservadora).

### Comando listo para ejecutar

Pre-condiciones (1 vez):

```bash
cd "C:\Users\shimano.sandbox\Desktop\APP VENDEDORES"
# 1. Verificar que _site existe y está fresco; si no:
BUILD_ENV=prod node scripts/pages/build-pages-site.mjs _site
# 2. Verificar que estoy en el alias/project correcto
firebase use default
firebase target --project app-vendedores-shimano
# Esperado: hosting app-vendedores-shimano (app-vendedores-shimano)
```

Deploy:

```bash
firebase deploy --only hosting:app-vendedores-shimano \
  --project app-vendedores-shimano \
  --message "R23 Frente F — paralelo prod hosting"
```

Esperado (basado en dry-run):

```text
=== Deploying to 'app-vendedores-shimano'...
i  deploying hosting
i  hosting[app-vendedores-shimano]: beginning deploy...
i  hosting[app-vendedores-shimano]: found 31 files in _site
+  hosting[app-vendedores-shimano]: file upload complete
i  hosting[app-vendedores-shimano]: finalizing version...
+  hosting[app-vendedores-shimano]: version finalized
i  hosting[app-vendedores-shimano]: releasing new version...
+  hosting[app-vendedores-shimano]: release complete

+  Deploy complete!

Project Console: https://console.firebase.google.com/project/app-vendedores-shimano/overview
Hosting URL: https://app-vendedores-shimano.web.app
```

Tiempo estimado: 30-60s (3.4 MB * ~30 files).

## Rollback inmediato

Si tras el deploy aparece una regresión atribuible al nuevo hosting:

### Opción A — Rollback a versión anterior

```bash
firebase hosting:clone \
  app-vendedores-shimano:live \
  app-vendedores-shimano:live \
  --project app-vendedores-shimano
```

(Clonea el canal live sobre sí mismo tomando la versión anterior en la
historia; Firebase Hosting preserva el historial de versions por 90 días).

Alternativa via Console: Hosting → Release history → Rollback.

### Opción B — Despublicar el site del todo

```bash
firebase hosting:disable --project app-vendedores-shimano --site app-vendedores-shimano
```

Devuelve el 404 que servía antes. GitHub Pages sigue siendo la URL de
producción comercial y no se ve afectada.

### Opción C — Rollback a la versión live anterior (2026-06-04)

La release del 2026-06-04 17:18:37 sigue disponible. Firebase reservará
el deploy nuevo + la anterior; el rollback vía Console toma la anterior en
<2 min.

## Verificación post-deploy (si se ejecuta)

- [ ] `curl -I https://app-vendedores-shimano.web.app/` → HTTP 200.
- [ ] `curl -I https://app-vendedores-shimano.web.app/sw.js` → 200 + `Cache-Control: no-cache, no-store, must-revalidate`.
- [ ] `curl -I https://app-vendedores-shimano.web.app/index.html` → 200 + `Cache-Control: no-cache, no-store, must-revalidate`.
- [ ] `curl -I https://app-vendedores-shimano.web.app/app.bundle.js` → 200 + `Cache-Control: public, max-age=3600, must-revalidate`.
- [ ] Response headers contienen `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`.
- [ ] GitHub Pages `https://shimano-arg.github.io/app-vendedores/` **sigue respondiendo 200** (no se tocó `deploy-pages.yml`).

Checklist completo de 13 puntos en `R23_FRENTE_F_VALIDACION_POSTERIOR.md`.

## Restricciones respetadas

- **NO** `gh pr merge --admin` ni `SKIP_PREPUSH`.
- **NO** force-push.
- **NO** se modificó `.firebaserc` (no hace falta).
- **NO** se modificó el workflow `deploy-pages.yml` → GitHub Pages sigue
  operativo durante y después del deploy paralelo.
- **NO** se desactiva ni se degrada el site `app-legacy-staging`.
- **NO** se trasladaron vendedores (R23 §2.2 reserva traslado comercial a
  autorización aparte).
- **NO** se tocó el escritor SAP.
- **NO** se habilitó App Check ni se tocó reCAPTCHA.
