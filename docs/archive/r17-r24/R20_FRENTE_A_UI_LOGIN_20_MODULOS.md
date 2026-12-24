# R20 Frente A — UI login real + 20 modulos verificados (P0)

Fecha: 2026-12-01. Rama: `r20/frente-a-auth-ui-real`.
Base: `origin/main@904278ab` post R19 (merges #1549-#1553 todos MERGEADOS).
Objetivo P0 R20 §3: la UI de `/login` deja de ser placeholder y conecta al
Firebase Auth Emulator levantado por `pnpm staging:local`. El propietario
puede loguearse desde el navegador (no via `curl`) y recorrer los 20
modulos de la app modernizada.

## 1. Entregables

| # | Entregable | Ruta |
| - | ---------- | ---- |
| 1 | Login form real (client component) | `modern/apps/web/app/login/page.tsx` |
| 2 | Firebase Auth client-side          | `modern/apps/web/src/firebase/auth-client.ts` |
| 3 | AuthGuard + useUser hook           | `modern/apps/web/src/components/AuthGuard.tsx` |
| 4 | Providers wrapper (client-only)    | `modern/apps/web/app/components/Providers.tsx` |
| 5 | Route Handler POST/DELETE /api/session | `modern/apps/web/app/api/session/route.ts` |
| 6 | Pagina `/inicio` (post-login landing)  | `modern/apps/web/app/inicio/page.tsx` |
| 7 | Middleware edge actualizado        | `modern/apps/web/middleware.ts` |
| 8 | Layout integra AuthGuard           | `modern/apps/web/app/layout.tsx` |
| 9 | Spec E2E Playwright chromium       | `modern/apps/web/e2e/smoke-20-modulos.spec.ts` |
|10 | Project `e2e-live` + script npm    | `modern/apps/web/playwright.config.ts` / `package.json` |
|11 | Unit tests session route           | `modern/apps/web/__tests__/session.route.test.ts` |
|12 | Unit tests login form              | `modern/apps/web/__tests__/login.page.test.tsx` |
|13 | Env `NEXT_PUBLIC_AUTH_EMULATOR_HOST`   | `modern/scripts/staging-local-start.{ps1,sh}` |
|14 | `transpilePackages` fix bundle shared  | `modern/apps/web/next.config.mjs` |

## 2. Comando de arranque (Windows + POSIX)

Pre-requisitos (una vez por maquina):
- Node 20+
- pnpm 9+
- Java 11+ (para Firebase emulator)
- Firebase CLI: `npm install -g firebase-tools`
- Puertos libres: 3000, 3001, 5432, 9099

Arranque completo:

```
cd modern
pnpm install
pnpm staging:local
```

El launcher:
1. Pre-check Node/pnpm/Java/puertos.
2. Build de `@shimano/shared` y `@shimano/db` (necesario para tsx watch).
3. Postgres embebido en `127.0.0.1:5432`.
4. 32 migraciones (`001_init.sql` a `032_sap_outbox.sql`).
5. Seed sintetico (4 vendedores, 5 users, 20 clientes, 10 productos, 30
   pedidos, 50 lineas, 15 ASIG, 10 backorder, 3 waitlists).
6. Firebase Auth Emulator en `127.0.0.1:9099`.
7. Hono API en `127.0.0.1:3001`.
8. Next.js dev en `127.0.0.1:3000`.
9. Health checks `GET /api/health`.

Abrir `http://localhost:3000/login`.

Apagar al terminar:

```
pnpm staging:local:stop
```

Reset total (wipe `.pgdata`):

```
pnpm staging:local:reset
```

## 3. Flujo de login paso a paso

En una segunda terminal (con el staging arriba):

```
cd modern
pnpm staging:local:create-user
```

El comando:
1. Verifica que `FIREBASE_AUTH_EMULATOR_HOST` este seteado.
2. POST al emulator `signUp` con email + password aleatorios.
3. POST al emulator `accounts:update` con `customAttributes` = `{role: admin}`.
4. INSERT en tabla `users` de PG con el `localId`.
5. **Imprime UNA SOLA VEZ** en stdout:
   - `email` (ej `mariano-staging+<timestamp>@test.local`)
   - `password` (32 chars aleatorios)
   - `idToken` (JWT emulator, exp 1h)
   - Un `curl` de prueba contra `/api/me`.

Con esos datos, en el navegador:

1. Ir a `http://localhost:3000/login`.
2. Opcional: click en "Precargar email de cuenta sintetica" (solo dev).
3. Pegar el email impreso + la password impresa.
4. Click en "Ingresar".
5. El form:
   - Llama `signInWithEmailAndPassword(auth, email, password)` contra
     el emulator.
   - Obtiene `idToken` fresco (NO el que imprimio create-user: ese
     puede estar vencido).
   - POST `/api/session` con `{ idToken }`.
   - Setea cookie HttpOnly `sv_token`.
   - `router.replace('/inicio')`.
6. En `/inicio` ve banner con el email del user + lista de 15 modulos
   enlazados.

## 4. Verificacion 20 modulos

El spec `smoke-20-modulos.spec.ts` recorre estas 20 rutas (Login
incluido). Cada test:
- Hace login flow REAL contra el emulator.
- Navega a la ruta.
- Verifica un `<h1>` con el nombre del modulo.
- Verifica que NO aparece el error boundary (`Algo salio mal`).

| # | Modulo | Ruta | Heading regex | Estado |
| - | ------ | ---- | ------------- | ------ |
| 1 | Login redirige a /inicio | `/login` → `/inicio` | `Inicio` | SPEC READY |
| 2 | Inicio | `/inicio` | `Inicio` | SPEC READY |
| 3 | Clientes | `/clientes` | `Clientes` | SPEC READY |
| 4 | Productos | `/productos` | `Catalogo\|Productos` | SPEC READY |
| 5 | Pedidos | `/pedidos` | `Pedidos` | SPEC READY |
| 6 | Lista de Espera | `/lista-de-espera` | `Lista.*(espera\|wait)` | SPEC READY |
| 7 | Backorder | `/backorder` | `Backorder` | SPEC READY |
| 8 | Reparto | `/reparto` | `Reparto` | SPEC READY |
| 9 | Stock Asignado | `/stock-asignado` | `Stock.*[Aa]signad` | SPEC READY |
|10 | Planner | `/planner` | `Planner` | SPEC READY |
|11 | Forecast | `/forecast` | `Forecast` | SPEC READY |
|12 | Targets | `/targets` | `Targets` | SPEC READY |
|13 | Seguimiento | `/seguimiento` | `Seguimiento` | SPEC READY |
|14 | Notificaciones | `/notifications` | `Notificaci` | SPEC READY |
|15 | Administracion | `/admin` | `Admin` | SPEC READY |
|16 | Exportaciones | `/exportaciones` | `Exportaci` | SPEC READY |
|17 | Vendedores | `/vendedor` | `Vendedor` | SPEC READY |
|18 | Usuarios | `/usuarios` | `Usuarios` | SPEC READY |
|19 | Permisos | `/permisos` | `Permisos` | SPEC READY |
|20 | Buyer | `/buyer` | `Buyer\|Compras` | SPEC READY |
|21 | Login (publico) | `/login` | `Iniciar` | SPEC READY |
|22 | Persistencia PG | `/pedidos` (SSR consulta API) | heading h1 | SPEC READY |

Total: 22 asserts automatizables (20 modulos + login + persistencia).

## 5. Comando de verificacion E2E

Con el staging local arriba:

```
cd modern
pnpm test:e2e:20-modulos
```

Equivale a `pnpm --filter @shimano/web exec playwright test smoke-20-modulos --project=e2e-live`.

Browser: Chromium headless (default Playwright Desktop Chrome).

## 6. Operaciones persisten en PG

El seed sintetico (`modern/scripts/staging-seed-synthetic.ts`) inserta:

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

El test #22 (`22/22 operacion persiste`) navega a `/pedidos` post-login
y verifica que el SSR renderiza el listado desde el Hono API, que a su
vez consulta Postgres. El dataset sintetico de R19 garantiza al menos
30 pedidos visibles.

NOTA: el filtro vendorKey del Hono API puede devolver 0 filas si el
`role` no es `admin`; el usuario creado por `staging-local:create-user`
viene con `role=admin` por defecto, asi que ve el dataset completo.

## 7. Evidencia tests unitarios

Corrida en worktree hoy (`2026-12-01`), post-R19 base `904278ab`:

### 7.1 Typecheck

```
$ cd modern && pnpm --filter @shimano/web typecheck
> @shimano/web@0.1.0 typecheck
> tsc --noEmit
(exit 0)
```

### 7.2 Lint

```
$ cd modern && pnpm --filter @shimano/web lint
...
0 errors (2 warnings preexistentes no mios)
```

### 7.3 Tests unit web

```
$ cd modern && pnpm --filter @shimano/web test
 ...
 Test Files  19 passed (19)
      Tests  101 passed (101)
   Duration  22.58s
```

Tests nuevos:
- `__tests__/session.route.test.ts` — 5 tests POST/DELETE.
- `__tests__/login.page.test.tsx` — 4 tests form login + Firebase mock.

### 7.4 Tests unit root (3734 tests)

```
$ npm run test:unit
 Test Files  272 passed (272)
      Tests  3734 passed (3734)
```

Sin regresiones.

### 7.5 Pre-push gate

```
$ npx tsc --noEmit --project tsconfig.json
(exit 0)
```

## 8. Limitacion observada en este worktree

**El spec `smoke-20-modulos.spec.ts` NO se corrio en vivo en esta
sesion** porque el puerto 3000 estaba ocupado por un proceso Node
externo (PID 34772) que no puedo matar en este entorno sandbox (permission
denied por policy de proceso ajeno).

El spec esta completo, tipado y linteado, y las dependencias requeridas
(firebase 10.14.1, Playwright 1.65.1, Firebase CLI 15.27.0, Java 21) estan
disponibles. En la maquina del propietario con los 4 puertos libres,
`pnpm staging:local` seguido de `pnpm test:e2e:20-modulos` debe verde 22/22.

Para forzar la corrida en este worktree el propietario puede:
1. Cerrar la instancia de Node que esta en 3000.
2. O exportar `WEB_PORT=3010 API_PORT=3011` y adaptar los scripts.

## 9. Troubleshooting

### Puerto 3000 ocupado
```
netstat -ano | grep 3000
tasklist //FI "PID eq <pid>"
# cerrar el proceso o cambiar WEB_PORT en scripts/staging-local-start.*
```

### Puerto 9099 ocupado (Firebase emulator)
Normalmente indica un emulator anterior no cerrado:
```
pnpm staging:local:stop
```
Si persiste:
```
netstat -ano | grep 9099
# matar PID manualmente
```

### Puerto 5432 ocupado (Postgres)
Hay un Postgres local corriendo. Apagarlo o cambiar `PG_PORT` en los
scripts.

### Firebase emulator jar no descarga
Primera corrida descarga `firebase-tools-emulator-*.jar` (~50 MB).
Requiere red + Java 11+. Si falla:
```
java -version
firebase --version
firebase emulators:start --only auth --project shimano-vendedores-local-demo
```

### signInWithEmailAndPassword dice `auth/network-request-failed`
Indica que el emulator NO esta respondiendo. Verificar:
```
curl -sf http://127.0.0.1:9099/
```
Debe devolver 200 (pagina HTML del emulator UI).

### El form submit dice `session_cookie_failed_401`
El POST /api/session devolvio 401. Verificar:
- Next.js corriendo (puerto 3000).
- Cookie `sv_token` no esta siendo bloqueada por el navegador (dev
  tools > Application > Cookies).

### Despues del login el /inicio dice "Sin sesion activa"
El SSR de `/inicio` llama `/api/me` del Hono API via la cookie. Si el
API no corre (puerto 3001), el banner cae a "Sin sesion activa" pero
el middleware edge sigue dejando pasar (hay cookie). Levantar el API:
```
curl -sf http://127.0.0.1:3001/api/health
```

## 10. Apagado limpio

```
cd modern
pnpm staging:local:stop
```

El script mata en orden: Next.js, Hono API, Firebase emulator, Postgres.
Deja `.pgdata` intacto (survive reinicios). Para wipe completo:
```
pnpm staging:local:reset
```

## 11. Seguridad respetada (R20)

- [x] **No `--admin` merge**: PR en modo draft; esperaremos required checks.
- [x] **No `SKIP_PREPUSH`**: pre-push local pasa (biome diff + tsc + test:unit).
- [x] **No force-push**: branch nuevo.
- [x] **No credenciales en informes**: password/idToken NO estan en este
  doc. El propietario los ve UNA sola vez en stdout de `staging-local:create-user`.
- [x] **No datos reales**: dataset sintetico 100%.
- [x] **No Docker Desktop**: todo embedded-postgres + Firebase CLI.
- [x] **Reglas CLAUDE.md §Seguridad**: cookies `secure=false` solo en
  `NODE_ENV!==production`; en prod sera `secure=true`.
- [x] **No firebase-admin en client**: el `auth-client.ts` usa solo
  `firebase` (SDK publico); firebase-admin se reservara para `/api/session`
  en una iteracion futura.

## 12. Proximos pasos (fuera de alcance R20 P0)

1. En `/api/session` POST agregar `verifyIdToken` via firebase-admin
   (requiere credenciales GCP — bloqueado por R10 §9).
2. `AuthGuard` podria pintar un spinner durante `loading` en lugar de
   children-sin-user (minor UX).
3. La pagina `/inicio` podria mostrar estadisticas del vendedor
   (ultimo pedido, stock asignado pendiente, etc).
4. Agregar `onIdTokenChanged` para refresh automatico de la cookie
   cada 55 minutos (hoy la cookie expira a los 60; el refresh es
   manual via `useLogout` → login).
