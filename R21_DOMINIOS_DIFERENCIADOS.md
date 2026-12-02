# R21 — Dominios diferenciados (prod / staging / GitHub Pages)

**Fecha:** 2026-12-02 · **Frente:** R21 §12
**Propósito:** evitar confusiones durante F4 y en la comunicación al equipo
sobre qué URL abrir, cuál conservar y cuál NO es "la nueva".

Fuente de verdad verificada en R21:
- `firebase projects:list`
- `firebase hosting:sites:list --project app-vendedores-shimano`
- `firebase hosting:sites:list --project app-vendedores-staging`
- `src/pure/firebase-env-guard.js` (allowlist PROD/STAGING)

---

## Tabla maestra

| Dominio | Project ID | Site ID | Propósito | Estado | NO confundir con |
|--------|-----------|---------|-----------|--------|------------------|
| `app-vendedores-shimano.web.app` | `app-vendedores-shimano` | `app-vendedores-shimano` | Firebase Hosting **PROD legacy** (destino F4) | hosting listo; deploy legacy en el flujo F4 | el de staging `app-vendedores-staging.web.app` |
| `app-vendedores-shimano.firebaseapp.com` | `app-vendedores-shimano` | (dominio alterno del mismo site) | mirror automático del anterior | activo por default en Firebase | ídem |
| `app-vendedores-staging.web.app` | `app-vendedores-staging` | `app-vendedores-staging` | staging para **modern** (Next/Hono) | hosting listo; usado por canary | el `app-legacy-staging.web.app` |
| `app-legacy-staging.web.app` | `app-vendedores-staging` | `app-legacy-staging` | staging para **legacy** (index.html) — pre-F4 | hosting listo; validación G8 corre aquí | el prod `app-vendedores-shimano.web.app` |
| `shimano-arg.github.io/app-vendedores/` (slug exacto a verificar por owner) | n/a (GitHub Pages) | gh-pages site | dominio **vigente actual** que los vendedores usan hoy | **conservar durante y después de F4** | la URL `.web.app` de prod — NO es automáticamente el mismo link |

**Allowlist en código** (`src/pure/firebase-env-guard.js`):

```js
PROD_HOSTNAMES   = ['shimano-arg.github.io', 'app-vendedores-shimano.web.app',
                    'app-vendedores-shimano.firebaseapp.com']
STAGING_HOSTNAMES = ['app-legacy-staging.web.app', 'app-vendedores-staging.web.app',
                     'app-vendedores-staging.firebaseapp.com']
```

El guard hace **hard-fail** si un bundle con `projectId=prod` se sirve
desde un hostname staging (bug R11 §6). No se debe desactivar.

---

## Reglas de uso

### R-01 — Deploy

- `firebase deploy --project default` → afecta **PROD** (`app-vendedores-shimano`).
- `firebase deploy --project staging` → afecta **STAGING** (`app-vendedores-staging`).
- Nunca omitir `--project` en una terminal autenticada con ambas cuentas.
- Nunca sustituir `site` por `project` en un mismo comando (ej.
  `--only hosting:app-legacy-staging` **NO** se refiere al project staging
  por sí solo; también requiere `--project staging`).

### R-02 — Comunicación al equipo

Mensaje tipo (reemplazar placeholders):

> "La nueva URL del portal es `https://app-vendedores-shimano.web.app`.
> El link anterior `<slug GitHub Pages actual>` sigue funcionando como
> respaldo mientras dure la ventana de transición."

**NO** decir "es el mismo link" — la URL cambia incluso si la pantalla y
los filtros se preservan. Esto evita que un vendedor abra el link viejo
guardado en favoritos y crea que ya está en la versión nueva.

### R-03 — reCAPTCHA / Firebase Auth / Maps

Cada consola de GCP mantiene su propia lista de dominios. Agregar siempre
**ambos** staging si se quiere habilitar staging para pruebas:

- `app-vendedores-staging.web.app`
- `app-legacy-staging.web.app`

Y los dos de prod si se levanta prod por `.web.app` (hoy aún no se
publica prod por ahí; la publicación es por GitHub Pages).

### R-04 — Conservar GitHub Pages

- R20 §F4 y R21 §12 reafirman: GitHub Pages queda **como respaldo** durante
  ≥ 7 días post-cutover.
- El workflow `pages-site` publica `_site/` (allowlist en
  `scripts/pages/build-pages-site.mjs`).
- La Fase 6 (`S25-S26`) del runbook F4 solo se ejecuta tras 14 días
  estables + autorización explícita.

### R-05 — SAP operativo

Ninguno de los cambios R21 toca la ruta SAP. El escritor SAP sigue por
`sapProxyCF` (secret `SAP_SL_PASSWORD` **prod**). El deploy R21 propuesto
(`getUsersDirectoryCF` a staging) no comparte secret con SAP.

---

## Instrucciones específicas para humano (recordatorio rápido)

| Si querés… | Abrí… | Comando CLI |
|-----------|-------|--------------|
| Probar la **nueva** app con datos reales (post-F4) | `https://app-vendedores-shimano.web.app` | — |
| Probar la app **modern** (Next) en staging | `https://app-vendedores-staging.web.app` | `firebase hosting:channel:open live --project staging --site app-vendedores-staging` |
| Probar el **legacy** (index.html) en staging antes de F4 | `https://app-legacy-staging.web.app` | `firebase hosting:channel:open live --project staging --site app-legacy-staging` |
| Usar el portal **actual** mientras dure el cutover | tu link habitual de GitHub Pages | no aplica |

**Si dudás:** el project ID del bundle que estás viendo se puede leer en
la consola del navegador: `window.__FIREBASE_CONFIG__?.projectId`. Debe
coincidir con la clasificación del dominio.
