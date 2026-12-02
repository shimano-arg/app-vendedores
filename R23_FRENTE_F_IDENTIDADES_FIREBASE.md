# R23 Frente F — Identidades Firebase verificadas

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-f-hosting-paralelo-g8-g9` ·
**Base:** `origin/main@4414a4bd`

Este documento consolida la identidad real de Firebase projects y sites
confirmada en vivo durante R23 (no asume `project_id == site_id`).

## Projects

| Alias | Project ID | Project Number | Uso |
|-------|-----------|----------------|-----|
| `default` | `app-vendedores-shimano` | 746111030735 | **Productivo** (actual, legacy, hosting paralelo) |
| `staging` | `app-vendedores-staging` | 60275089405 | Staging (hosting legacy + hosting app2 + Functions staging) |

Comando ejecutado:

```bash
firebase projects:list
```

Output confirmado (bot.shimano.pesca@gmail.com autenticado):

```text
Project Display Name       Project ID                        Project Number
app-vendedores-shimano     app-vendedores-shimano (current)  746111030735
app-vendedores-staging     app-vendedores-staging            60275089405
```

## Hosting sites por project

### `app-vendedores-shimano` (productivo)

```bash
firebase hosting:sites:list --project app-vendedores-shimano
```

| Site ID | Default URL | Último release |
|---------|-------------|---------------|
| `app-vendedores-shimano` | https://app-vendedores-shimano.web.app | **2026-06-04 17:18:37** (nunca re-deployed) |

Estado actual: HTTP 404 (sin contenido publicado tras el deploy inicial de
junio). Para publicar paralelo al GitHub Pages hace falta ejecutar el deploy
descrito en `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md`.

Comando canal live:

```bash
firebase hosting:channel:list --project app-vendedores-shimano --site app-vendedores-shimano
```

Output:

```text
Channel ID  Last Release Time    URL                                     Expire Time
live        2026-06-04 17:18:37  https://app-vendedores-shimano.web.app  never
```

### `app-vendedores-staging` (staging)

```bash
firebase hosting:sites:list --project app-vendedores-staging
```

| Site ID | Default URL | Rol |
|---------|-------------|-----|
| `app-legacy-staging` | https://app-legacy-staging.web.app | Mirror del legacy para probar PRs antes del cutover |
| `app-vendedores-staging` | https://app-vendedores-staging.web.app | Staging del nuevo bundle `app2` (modern) |

Estado actual: ambos devuelven `200 OK`; `app-legacy-staging` tiene bundle de
2.88 MB servido correctamente (`Content-Type: text/html`).

## Aliases en `.firebaserc`

Archivo `C:\Users\shimano.sandbox\Desktop\APP VENDEDORES\.firebaserc`:

```json
{
  "projects": {
    "default": "app-vendedores-shimano",
    "staging": "app-vendedores-staging"
  },
  "targets": {
    "app-vendedores-shimano": {
      "hosting": {
        "app-vendedores-shimano": ["app-vendedores-shimano"]
      }
    },
    "app-vendedores-staging": {
      "hosting": {
        "app2-staging": ["app-vendedores-staging"],
        "app-legacy-staging": ["app-legacy-staging"]
      }
    }
  }
}
```

Observaciones R23:

- El alias `staging` ya existía desde R21 Frente E (PR R21).
- El target `app-vendedores-shimano` ya estaba mapeado al site productivo.
- **No se tocó `.firebaserc`** en R23 Frente F — alcanza con lo existente.
- `firebase use default` → `Now using alias default (app-vendedores-shimano)`.

## Dependencia con `firebase.json`

En R23 Frente F se agregó un **tercer** entry en el array `hosting[]` del
`firebase.json`, correspondiente al target `app-vendedores-shimano`
(productivo). Ver `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md` para el diff.

## Bloqueos residuales

Ninguno de identidad. Firebase CLI autenticado como
`bot.shimano.pesca@gmail.com` tiene permiso para leer todos los projects y
sites. Un hostbot con rol `Firebase Hosting Admin` puede ejecutar el deploy
descrito en el documento de deploy.

## Autorización Mariano

R23 §2 decisión 5 + §16 autoriza la publicación paralela a
`app-vendedores-shimano.web.app` sin trasladar vendedores (R23 §2.2 reserva
ese paso para autorización aparte).
