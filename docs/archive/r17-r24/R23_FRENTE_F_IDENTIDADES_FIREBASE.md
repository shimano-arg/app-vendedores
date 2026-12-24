# R23 Frente F — Identidades Firebase verificadas

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-f-hosting-paralelo-g8-g9` ·
**Base:** `origin/main@4414a4bd`

Este documento consolida la identidad real de Firebase projects y sites
confirmada en vivo durante R23 (no asume `project_id == site_id`).

## Projects

| Alias | Project ID | Project Number | Uso |
|-------|-----------|----------------|-----|
| `default` | `<PROJECT_PROD>` | 746111030735 | **Productivo** (actual, legacy, hosting paralelo) |
| `staging` | `app-vendedores-staging` | 60275089405 | Staging (hosting legacy + hosting app2 + Functions staging) |

Comando ejecutado:

```bash
firebase projects:list
```

Output confirmado (bot.shimano.pesca@<REDACTED-R23> autenticado):

```text
Project Display Name       Project ID                        Project Number
<PROJECT_PROD>     <PROJECT_PROD> (current)  746111030735
app-vendedores-staging     app-vendedores-staging            60275089405
```

## Hosting sites por project

### `<PROJECT_PROD>` (productivo)

```bash
firebase hosting:sites:list --project <PROJECT_PROD>
```

| Site ID | Default URL | Último release |
|---------|-------------|---------------|
| `<PROJECT_PROD>` | https://<PROJECT_PROD>.web.app | **2026-06-04 17:18:37** (nunca re-deployed) |

Estado actual: HTTP 404 (sin contenido publicado tras el deploy inicial de
junio). Para publicar paralelo al GitHub Pages hace falta ejecutar el deploy
descrito en `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md`.

Comando canal live:

```bash
firebase hosting:channel:list --project <PROJECT_PROD> --site <PROJECT_PROD>
```

Output:

```text
Channel ID  Last Release Time    URL                                     Expire Time
live        2026-06-04 17:18:37  https://<PROJECT_PROD>.web.app  never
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

Archivo `%USERPROFILE%\Desktop\APP VENDEDORES\.firebaserc`:

```json
{
  "projects": {
    "default": "<PROJECT_PROD>",
    "staging": "app-vendedores-staging"
  },
  "targets": {
    "<PROJECT_PROD>": {
      "hosting": {
        "<PROJECT_PROD>": ["<PROJECT_PROD>"]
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
- El target `<PROJECT_PROD>` ya estaba mapeado al site productivo.
- **No se tocó `.firebaserc`** en R23 Frente F — alcanza con lo existente.
- `firebase use default` → `Now using alias default (<PROJECT_PROD>)`.

## Dependencia con `firebase.json`

En R23 Frente F se agregó un **tercer** entry en el array `hosting[]` del
`firebase.json`, correspondiente al target `<PROJECT_PROD>`
(productivo). Ver `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md` para el diff.

## Bloqueos residuales

Ninguno de identidad. Firebase CLI autenticado como
`bot.shimano.pesca@<REDACTED-R23>` tiene permiso para leer todos los projects y
sites. Un hostbot con rol `Firebase Hosting Admin` puede ejecutar el deploy
descrito en el documento de deploy.

## Autorización Mariano

R23 §2 decisión 5 + §16 autoriza la publicación paralela a
`<PROJECT_PROD>.web.app` sin trasladar vendedores (R23 §2.2 reserva
ese paso para autorización aparte).
