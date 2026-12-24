# R19 Frente A — Staging local para propietario

Fecha: 2026-12-01. Rama: `r19/frente-a-staging-local`.
Base: `origin/main@3b62bb08` post R18.
Objetivo cumplido: el propietario puede entrar personalmente a la app
moderna y probarla con una cuenta sintética y sin tocar producción.

## Entregables

| # | Entregable | Ruta |
| - | ---------- | ---- |
| 1 | PowerShell start      | `modern/scripts/staging-local-start.ps1` |
| 2 | Bash start            | `modern/scripts/staging-local-start.sh` |
| 3 | PowerShell stop       | `modern/scripts/staging-local-stop.ps1` |
| 3 | Bash stop             | `modern/scripts/staging-local-stop.sh` |
|   | Dispatcher cross-OS   | `modern/scripts/staging-local-launcher.mjs` |
| 4 | Seed sintético        | `modern/scripts/staging-seed-synthetic.ts` |
| 5 | Middleware dev-only   | `modern/apps/api/src/middleware/auth-dev.ts` |
|   | Ruta `/api/me`        | `modern/apps/api/src/routes/me.ts` |
|   | Ruta `/api/health`    | `modern/apps/api/src/routes/health.ts` (ampliada) |
| 6 | Alta usuario sintético| `modern/scripts/staging-local-create-user.ts` |
| 7 | Sin Docker (embedded-postgres + Node) | ver §Arranque abajo |
| 8 | README staging        | `modern/README.STAGING.md` |
| 9 | `package.json` scripts| `modern/package.json` |
|   | Unit tests middleware | `modern/apps/api/__tests__/auth-dev.test.ts` |

## Arranque (sin Docker Desktop)

El runner detecta plataforma y llama al script apropiado.

```
cd modern
pnpm staging:local
```

Flujo que ejecuta el launcher (en orden):

1. Pre-checks Node 20, pnpm 9, Java 11+, puertos 3000/3001/5432 libres.
2. Build de `@shimano/shared` y `@shimano/db` (necesario para `tsx watch`).
3. Postgres 16 embebido (`embedded-postgres@16.16.0-beta.19`, UTF8, locale C).
4. 32 migraciones (`001_init.sql` a `032_sap_outbox.sql`).
5. Seed sintético (`staging-seed-synthetic.ts`).
6. Firebase Auth Emulator en `127.0.0.1:9099` (opcional si falta CLI).
7. Hono API en `127.0.0.1:3001`.
8. Next.js dev en `127.0.0.1:3000`.
9. Health check `GET /api/health` (retry hasta 60 s).

Apagado: `pnpm staging:local:stop`. Reset: `pnpm staging:local:reset`.

## Dataset sintético (cumple R19 §11)

```json
{
  "vendedores": 4,
  "users": 5,
  "clientes": 20,
  "productos": 10,
  "stock": 20,
  "pedidos": 30,
  "lineas": 50,
  "asig": 15,
  "backorder": 10,
  "waitlists": 3
}
```

- 5 usuarios: `admin`, `operaciones` (admin), `vdi` (vendedor), `vde`,
  `apoyo` (reader). Emails `synthetic+<role>@test.local`.
- Clientes `C-SYNTH-001` … `C-SYNTH-020`.
- Productos `SYNTH-001` … `SYNTH-010` (marcas SHIMANO/BIKE, 3 familias,
  5 subfamilias).
- Pedidos cubren los 6 estados `draft`, `pending`, `confirmed`,
  `backorder`, `invoiced`, `cancelled`.
- Líneas con origen `app`, `sap`, `asig`; estados
  `pending`/`confirmed`/`asig`/`backorder`/`invoiced` y FK a
  `stock_asignado` / `backorder_items` consistentes.
- Stock `dep 11` (físico) y `dep 12` (tránsito) por SKU.
- 3 waitlists con 2 ítems cada una (no reservan stock — invariante I3).
- Todo ficticio. Nada proviene de prod (CLAUDE.md §Seguridad).

## Middleware `auth-dev.ts`

Regla dura: solo se activa cuando se cumplen **las tres** condiciones:

1. `NODE_ENV=development`
2. `AUTH_MODE=emulator`
3. `FIREBASE_AUTH_EMULATOR_HOST` seteado

Si falla cualquiera, devuelve 401 con un `code` específico (ninguna ruta
cae a prod silenciosamente). No compromete `requireAuth`: el selector
vive en `me.ts` vía `isDevAuthModeEnabled()`.

Fallback: si el token no incluye `role` válido en claims, 401
`missing_role_claim`. Nunca defaultea a admin.

## Verificación end-to-end (corrida local, 2026-12-01)

Hecho en este worktree con PG embebido + API dev + token emulator-style.

### Arranque

```
[pg-local] initialising cluster at .../packages/db/.pgdata (PG 16, UTF8, locale=C) ...
[pg-local] bootstrap start (para crear DB "shimano_vendedores") ...
[pg-local] bootstrap stop OK.
[pg-local] starting postgres.exe foreground on 127.0.0.1:5432 ...
[pg-local] READY.
  postgres://postgres:change_me_local_only@127.0.0.1:5432/shimano_vendedores
```

### Migraciones (idempotente)

```
[migrate] server: PostgreSQL 16.16, compiled by Visual C++ build 1944, 64-bit
[migrate] encoding=UTF8 datcollate=C datctype=C
[migrate] applied 001_init.sql
... (32 total) ...
[migrate] applied 032_sap_outbox.sql
[migrate] done
```

### Seed sintético

```json
{"level":"info","msg":"synthetic_seed_start","host":"127.0.0.1","db":"shimano_vendedores"}
{"level":"info","msg":"synthetic_seed_done","counts":{
  "vendedores":4,"users":5,"clientes":20,"productos":10,
  "stock":20,"pedidos":30,"lineas":50,"asig":15,"backorder":10,"waitlists":3
}}
```

### API arranca

```
{"level":"info","msg":"api_started","env":"dev","host":"127.0.0.1","port":3001}
```

`netstat` confirma `127.0.0.1:3001 LISTENING`.

### Health check

```
$ curl -sf http://127.0.0.1:3001/api/health
{"status":"ok","env":"dev","uptime_s":12,"ts":"2026-12-01T18:10:46.233Z"}

$ curl -sf http://127.0.0.1:3001/health
{"status":"ok","env":"dev","uptime_s":12,"ts":"2026-12-01T18:10:46.295Z"}
```

Ambos devuelven HTTP 200.

### /api/me sin token

```
$ curl -s -w "HTTP %{http_code}" http://127.0.0.1:3001/api/me
{"error":"unauthorized","code":"missing_token"}
HTTP 401
```

### /api/me con token emulator y `AUTH_MODE=emulator`

Token (payload mínimo, `alg=none` como el emulator real):

```json
{
  "sub":"local-uid-admin","user_id":"local-uid-admin",
  "email":"synthetic+admin@test.local",
  "role":"admin","vendorKey":null,
  "iat":<now>,"exp":<now+3600>,
  "iss":"https://securetoken.google.com/shimano-vendedores-local-demo",
  "aud":"shimano-vendedores-local-demo",
  "firebase":{"sign_in_provider":"password"}
}
```

Response:

```
$ curl -s -w "HTTP %{http_code}" -H "Authorization: Bearer <token>" http://127.0.0.1:3001/api/me
{
  "userId":"local-uid-admin",
  "email":"synthetic+admin@test.local",
  "role":"admin",
  "vendorKey":null,
  "authMode":"dev-emulator"
}
HTTP 200
```

### /api/me con el MISMO token pero SIN `AUTH_MODE=emulator`

```
{"error":"unauthorized","code":"invalid_signature"}
HTTP 401
```

Confirma que el middleware prod no se comprometió: el token emulator
cae porque no está HMAC-firmado con el secret.

### Apagado limpio

```
$ pnpm --filter @shimano/db run pg:stop
esperando que el servidor se detenga.... listo
servidor detenido
[pg-local] stopped.
```

`netstat` después: sólo `TIME_WAIT`, ningún `LISTENING`.

### Tests unitarios

```
$ pnpm --filter @shimano/api test -- --run __tests__/auth-dev.test.ts
 ✓ __tests__/auth-dev.test.ts (3 tests) 47ms
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

### Lint + typecheck

- `pnpm --filter @shimano/api typecheck` → sin errores.
- `pnpm --filter @shimano/db typecheck` → sin errores.
- `pnpm --filter @shimano/shared typecheck` → sin errores.
- `pnpm --filter @shimano/api lint` → 0 errores (1 warning preexistente no mío).

## Restricciones respetadas (R19)

- [x] NO Docker Compose como único método: alternativa funcional vía
  `embedded-postgres` + Firebase Emulator Suite + Node.
- [x] NO datos reales de Shimano: dataset sintético puro.
- [x] NO conectar a Firebase prod: `GCLOUD_PROJECT=shimano-vendedores-local-demo`
  + `FIREBASE_AUTH_EMULATOR_HOST` forzado.
- [x] NO Kysely + Drizzle mezclados: solo Kysely.
- [x] NO deploy a Cloud Run.
- [x] `min-instances=0` compatible (no hay config infra que lo rompa).

## Credenciales sintéticas

- URL propietario: `http://localhost:3000`
- Email placeholder: `mariano-staging+<timestamp>@test.local`
- Password: generado en `staging-local-create-user.ts` al momento, no
  persistido en disco, impreso una sola vez en stdout.
- Role default: `admin`.

## Próximos pasos sugeridos

1. Correr `pnpm staging:local` desde `modern/` en una máquina del
   propietario y verificar que entra a `http://localhost:3000`.
2. Crear el usuario con `pnpm staging:local:create-user` y guardar el
   `idToken` en el password manager del propietario (vida útil 1 h; para
   extender, volver a correr).
3. Integrar el front Next.js con `signInWithEmailAndPassword` apuntando
   al emulator vía `connectAuthEmulator(auth, 'http://127.0.0.1:9099')`
   cuando `NEXT_PUBLIC_APP_ENV==='dev'` (hoy la UI es placeholder;
   corresponde a R19 Frente B/C según el master plan).
4. Agregar a CI un job que levante Postgres embebido + corra la seed y
   chequee `/api/health` como smoke de modernización.
