# Runbook R10 F4 — Corte productivo GitHub Pages → Firebase Hosting

**Scope:** migrar el hosting primario de la PWA legacy (hoy en GitHub Pages
via `.github/workflows/deploy-pages.yml`) a un sitio Firebase Hosting en el
project productivo, con un procedimiento verificable y un rollback
documentado. Este runbook **no ejecuta** el corte: lo documenta de forma
reproducible para cuando la gobernanza autorice F4.

**Pre-requisito:** R10 §5 cerrado con staging legacy validado (sitio
`app-legacy-staging` en el project `app-vendedores-staging`) — ver
`R10_HOSTING_STAGING_REAL_REPORT.md` en MODERNIZACION_MASTER para la
evidencia.

**Prohibido mientras F4 no sea autorizado:**

- Deploy a hosting productivo nuevo.
- Apagar `deploy-pages.yml` sin dejar el reemplazo validado y publicado.
- Cambiar DNS / dominio custom antes de confirmar que la URL nueva sirve
  respuestas 200 para los assets requeridos.

---

## 1. Diagrama del estado actual (previo a F4)

```
                               GitHub Pages (primario)
usuario ────▶ shimano-arg.github.io/app-vendedores/ ────▶ _site/ (build-pages-site.mjs)
                               Service worker legacy
                               No permite dominio privado sin plan paid

                               Firebase Hosting staging (piloto React)
                            ▶  app-legacy-staging.web.app  (F3 R10 §5)
                               Project app-vendedores-staging (aislado)
                               Site creado 2026-11-30
```

El build en ambos destinos usa el mismo script `scripts/pages/build-pages-site.mjs`
sobre el mismo ROOT (allowlist explícita: `index.html`, `app.bundle.js`,
`sw.js`, `manifest.json`, `styles/apple-design.css`, `geo.json`, `stock.json`,
páginas públicas, íconos y `chunks/*.js`). No se publica documentación
privada, tests ni código del backend.

---

## 2. Pre-requisitos verificables

Antes de iniciar F4:

- [ ] Staging legacy sirve `index.html` con HTTP 200 por 48 h sin regresiones.
- [ ] Los 17 casos de #1506 (OPT_1_STAGING_TEST_PLAN.md) pasan en staging.
- [ ] Los casos críticos de #1508 STOCK_FRESHNESS pasan en staging.
- [ ] Mariano aprueba el corte por canal autorizado (ver ACCIONES_HUMANAS_PENDIENTES_CONSOLIDADAS.md).
- [ ] Ventana de mantenimiento comunicada al equipo comercial (≥ 48 h de aviso).
- [ ] Rollback DNS probado una vez en seco (entry en CloudFlare o equivalente).
- [ ] CI con permisos efímeros para publicar al sitio productivo nuevo
      (ver AI_08_BRANCH_PROTECTION_PLAN.md si aplica).

---

## 3. Alta del sitio Firebase Hosting productivo

El project productivo (`app-vendedores-shimano`) hoy no tiene un sitio
Firebase Hosting para el legacy. El procedimiento para crearlo es:

```bash
# (GOVERNANCE) ejecutar desde workstation autorizada tras aprobación F4
firebase hosting:sites:create app-legacy-prod --project <PROJECT_PROD>

# Verifica que el sitio exista:
firebase hosting:sites:list --project <PROJECT_PROD>

# Asocia target 'app-legacy' al sitio recién creado:
firebase target:apply hosting app-legacy app-legacy-prod --project <PROJECT_PROD>
```

Resultado esperado:

- Nuevo sitio `app-legacy-prod` servido desde `https://app-legacy-prod.web.app`.
- `.firebaserc` queda con un `targets.<PROJECT_PROD>.hosting.app-legacy` apuntando a `app-legacy-prod`.

No contratar dominio paid ni plan Blaze dedicado para este paso: el sitio
básico de Firebase Hosting está en free tier.

---

## 4. Añadir el target productivo a `firebase.json`

Agregar una tercera entrada al array `hosting[]`, hermana de las dos actuales
(`app2-staging` y `app-legacy-staging`):

```jsonc
{
  "target": "app-legacy",
  "public": "_site",
  "ignore": ["firebase.json", "**/.*", "**/node_modules/**"],
  "headers": [
    {
      "source": "/sw.js",
      "headers": [
        { "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }
      ]
    },
    {
      "source": "/index.html",
      "headers": [
        { "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }
      ]
    }
  ],
  "rewrites": [ { "source": "**", "destination": "/index.html" } ]
}
```

- `public: "_site"` reutiliza el output del mismo script (ver §1).
- `rewrites` global SPA replica el comportamiento de GitHub Pages
  (`.nojekyll` + fallback a `index.html`).
- Los headers `no-cache` sobre `sw.js` e `index.html` previenen el bug
  del PWA bundle network-first (ver bitácora del proyecto QuilGym v25).

---

## 5. Construir y desplegar

```bash
# Build reproducible: mismo input que GitHub Pages hoy.
node scripts/pages/build-pages-site.mjs _site

# Deploy sólo del hosting productivo, nunca generico:
firebase deploy --only hosting:app-legacy --project <PROJECT_PROD>
```

Checks post-deploy obligatorios:

1. `curl -sI https://app-legacy-prod.web.app/` → HTTP 200, `Content-Type: text/html`.
2. `curl -sI https://app-legacy-prod.web.app/sw.js` → 200 con
   `Cache-Control: no-cache, no-store, must-revalidate`.
3. `curl -s https://app-legacy-prod.web.app/stock.json | head -1` → JSON válido.
4. `curl -sI https://app-legacy-prod.web.app/app.bundle.js` → 200, tamaño > 1 MB.
5. Abrir en un navegador sin login y verificar que la pantalla de login
   carga. **No** autenticarse hasta que la ventana de corte lo autorice.

---

## 6. Corte (DNS / dominio público)

Opciones ordenadas por riesgo creciente:

### 6.1 Sin dominio custom

Durante el período de paralelo:

- Dejar GitHub Pages activo (`shimano-arg.github.io/app-vendedores/`).
- El frontend productivo se sirve desde `app-legacy-prod.web.app`.
- Comunicar al equipo que use la URL nueva. Las dos coexisten.

Rollback: retirar la URL nueva de la comunicación. GitHub Pages queda
intacto.

### 6.2 Con dominio custom

- Agregar dominio custom al sitio Firebase Hosting (Console Firebase,
  "Add custom domain"). Firebase emite certificado TLS.
- Esperar verificación DNS (puede tardar horas).
- Hacer el flip DNS (CNAME → `app-legacy-prod.web.app`) en una ventana
  acordada.
- Mantener el record anterior guardado para rollback (TTL bajo durante la
  ventana).

Rollback DNS: restaurar el CNAME anterior al valor de GitHub Pages
(`shimano-arg.github.io`).

---

## 7. Apagado controlado de GitHub Pages

Solo cuando F4 lleve ≥ 7 días en productivo sin regresiones:

1. Convertir `.github/workflows/deploy-pages.yml` a `workflow_dispatch`
   manual (quitar el trigger `push` a `main`). Mantener el archivo para
   reactivar en rollback.
2. Marcar en README que el hosting primario es Firebase Hosting.
3. En semana +2, remover el workflow si no hubo reactivaciones.

**No** borrar el archivo workflow antes de la ventana completa: el
rollback D7 depende de que exista.

---

## 8. Rollback completo (ETA < 15 min)

Escenario: F4 recién cortado, aparece regresión crítica.

1. Revertir DNS al valor anterior (ver §6.2) — si hubo cambio de dominio.
2. Reactivar workflow GitHub Pages: push de commit vacío a `main`.
3. Verificar `https://shimano-arg.github.io/app-vendedores/` responde 200.
4. Documentar el incidente en ACCIONES_HUMANAS_PENDIENTES_CONSOLIDADAS.md
   y abrir PR con el fix.

Rollback no-DNS (si §6.1): quitar la comunicación de la URL Firebase.
Usuarios siguen con GitHub Pages.

---

## 9. Checklist de verificación F4 cerrado

- [ ] `app-legacy-prod.web.app` sirve HTTP 200 desde ≥ 48 h.
- [ ] Equipos comercial, VDI y VDE pueden loguearse y operar sin errores
      en console.
- [ ] 0 errores nuevos relacionados en Sentry (ver proyecto
      `app-vendedores`).
- [ ] `app_config/firestore_quota` sin spike (lo contrario indicaría más
      reads por bug de listeners).
- [ ] Workflow `deploy-pages.yml` queda en `workflow_dispatch` como
      backup.

Al checkearse los 5, F4 pasa a estado `SHIPPED`.
