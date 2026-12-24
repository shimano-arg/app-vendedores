# Staging LOCAL — App Vendedores Shimano (R19 Frente A)

Entorno de pruebas reproducible para el propietario. Corre 100 % local
sin Docker Desktop: PostgreSQL 16 embebido, Firebase Auth Emulator,
Hono API y Next.js dev, orquestados por un único comando.

> **Importante.** Todo el dataset es sintético. No se copian datos de
> producción (clientes, pedidos, empleados). Los scripts rechazan cualquier
> conexión a Firebase prod porque usan el host del emulator.

## Prerrequisitos

| Herramienta  | Versión mínima | Para qué                              |
| ------------ | -------------- | ------------------------------------- |
| Node.js      | 20.11          | API, scripts, Next.js dev             |
| pnpm         | 9.0            | workspaces + ejecución de scripts     |
| Java (JDK)   | 11             | Firebase Auth Emulator                |
| Firebase CLI | 13             | Emulator; opcional si no querés login |

Chequeo rápido:

```sh
node --version      # v20+ ok
pnpm --version      # 9+ ok
java -version       # 11+ ok
firebase --version  # 13+ ok (opcional)
```

Primera vez: `pnpm install` desde `modern/`.

## Arrancar

Un solo comando (detecta sistema operativo y llama al script correcto):

```sh
pnpm --dir modern staging:local
```

En PowerShell directo también podés:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File modern\scripts\staging-local-start.ps1
```

En POSIX:

```sh
bash modern/scripts/staging-local-start.sh
```

El script, en orden:

1. Chequea Node / pnpm / Java / puertos libres.
2. Levanta Postgres 16 embebido en `127.0.0.1:5432` (sin admin, sin Docker).
3. Aplica todas las migraciones `001_init.sql` … `032_sap_outbox.sql`.
4. Corre `scripts/staging-seed-synthetic.ts` (dataset ficticio).
5. Levanta el Firebase Auth Emulator en `127.0.0.1:9099` (si Firebase CLI
   está instalado; si no, se saltea con un warning).
6. Arranca Hono API en `127.0.0.1:3001`.
7. Arranca Next.js dev en `127.0.0.1:3000`.
8. Hace health check contra `/api/health` (HTTP 200 esperado).

Cuando termina, imprime un banner con URLs.

| Servicio     | URL                                           |
| ------------ | --------------------------------------------- |
| Web UI       | `http://localhost:3000`                       |
| API          | `http://localhost:3001`                       |
| Health       | `http://localhost:3001/api/health`            |
| Auth emu     | `http://127.0.0.1:9099`                       |
| Postgres     | `127.0.0.1:5432` db `shimano_vendedores`      |

## Crear usuario propietario y obtener token

```sh
pnpm --dir modern staging:local:create-user
```

Default: rol `admin`, email `mariano-staging+<timestamp>@test.local`.
Opciones:

```sh
# otro rol
pnpm --dir modern staging:local:create-user -- --role=vendedor

# email custom
pnpm --dir modern staging:local:create-user -- --role=admin --email=propietario@test.local
```

Imprime **una sola vez** email, password (random 32 chars),
`localId`, `idToken` y un `curl` listo para probar `/api/me`.
Nada se persiste en disco.

> El `idToken` del emulator expira ~1 hora después. Para extender, volver
> a correr `staging:local:create-user` con el mismo email (lanza 400 si
> ya existe; en ese caso usá otro email o resetea con `staging:local:reset`).

## Health checks

```sh
# API
curl -sf http://localhost:3001/api/health | jq
# -> { "status":"ok", "env":"dev", "uptime_s":N, "ts":"..." }

# Me (con token del paso anterior)
curl -sf -H "Authorization: Bearer $ID_TOKEN" http://localhost:3001/api/me | jq
# -> { "userId":"...", "email":"...", "role":"admin",
#      "vendorKey":null, "authMode":"dev-emulator" }
```

## Apagado

```sh
pnpm --dir modern staging:local:stop
```

Envía SIGTERM/Stop-Process a cada PID registrado (web, api, auth-emulator,
postgres) + `pg_ctl stop -m fast` + kill de huérfanos que sigan ocupando
puertos. Es idempotente.

## Reset completo del dataset

```sh
pnpm --dir modern staging:local:reset
```

Apaga + `rm -rf packages/db/.pgdata` + re-arranca limpio.
Útil cuando querés volver al estado inicial sin cambios.

## Variables de entorno relevantes

Setteadas automáticamente por el script; podés sobreescribirlas antes
de llamar al launcher:

| Variable                     | Default                                   |
| ---------------------------- | ----------------------------------------- |
| `NODE_ENV`                   | `development`                             |
| `APP_ENV`                    | `dev`                                     |
| `AUTH_MODE`                  | `emulator`                                |
| `FIREBASE_AUTH_EMULATOR_HOST`| `127.0.0.1:9099`                          |
| `GCLOUD_PROJECT`             | `shimano-vendedores-local-demo`           |
| `POSTGRES_PORT`              | `5432`                                    |
| `API_PORT`                   | `3001`                                    |
| `API_HOST`                   | `127.0.0.1`                               |
| `API_CORS_ORIGIN`            | `http://localhost:3000`                   |
| `NEXT_PUBLIC_API_BASE_URL`   | `http://localhost:3001`                   |

## Troubleshooting

### Puerto ocupado

```
[staging-local] FAIL Puerto 5432 ocupado. ...
```

Correr `pnpm --dir modern staging:local:stop`. Si persiste, usar
`Get-NetTCPConnection -LocalPort 5432` (PowerShell) o `lsof -i TCP:5432`
(POSIX) para identificar al proceso y matarlo.

### Java no encontrado (Firebase Emulator)

```
[staging-local] FAIL java no encontrado (requerido para Firebase emulator)
```

Instalar OpenJDK 17+ (Temurin o similar). El API arranca igual pero
`/api/me` rechaza todos los tokens hasta que el emulator esté arriba.

### PG lock / cluster viejo

```
[pg-local] Cluster existente en ... es PG X, se esperaba PG 16.
```

Correr `pnpm --dir modern staging:local:reset`. Borra `.pgdata` y
re-inicializa un cluster PG 16 limpio.

### Next tarda mucho

La primera compilación de Next 16 puede tardar 60-120 s. Si pasa ese
tiempo sin éxito, revisar `modern/scripts/logs/web.log`.

### Emulator pide loguearse a Firebase

```
Error: Not logged in; please run firebase login
```

El emulator funciona offline con `--project <demo>` sin login. El script
usa `shimano-vendedores-local-demo` para evitar tocar el proyecto real.
Si el CLI insiste, correr `firebase login:ci` y seguir las instrucciones,
o setear `FIREBASE_TOKEN=any` antes del launcher.

## Qué está y qué no está incluido

Incluido (R19 §11):

- Dataset sintético: 5 usuarios (admin/vdi/vde/apoyo/operaciones), 4
  vendedores, 20 clientes `C-SYNTH-*`, 10 productos `SYNTH-*`, 30 pedidos
  cubriendo 6 estados, 50 líneas (stock/ASIG/BO/invoiced), 20 filas de
  stock en dep 11 + 12, 3 waitlists con 2 items c/u.
- Middleware `auth-dev.ts` que acepta tokens del Firebase Auth Emulator
  SOLO con `NODE_ENV=development` + `AUTH_MODE=emulator`.
- Endpoint `/api/health` + `/api/me` para verificar el pipeline.
- Health checks post-arranque con retry.

NO incluido (fuera del scope):

- Deploy a Cloud Run (R19 §11 restricción).
- Datos reales de SAP / Firebase prod.
- Firebase Admin SDK con credenciales productivas (prod usa
  `AUTH_PROVIDER=firebase` + `GOOGLE_APPLICATION_CREDENTIALS`).
- Drizzle ORM (R19 §14: sólo Kysely).

## Referencias

- `modern/scripts/staging-local-start.ps1` / `.sh` — orquestador.
- `modern/scripts/staging-local-stop.ps1` / `.sh` — apagado limpio.
- `modern/scripts/staging-local-launcher.mjs` — dispatcher cross-OS.
- `modern/scripts/staging-seed-synthetic.ts` — dataset ficticio.
- `modern/scripts/staging-local-create-user.ts` — alta en emulator + PG.
- `modern/apps/api/src/middleware/auth-dev.ts` — middleware dev-only.
- `modern/apps/api/src/routes/me.ts` — `/me` y `/api/me`.
- `modern/apps/api/src/routes/health.ts` — `/health` y `/api/health`.
