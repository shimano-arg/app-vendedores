# R24 P5.E — Admin + Auth + Notifications legacy style

**Fecha**: 2026-12-02
**Base**: `21c488df` (main @ R24 P7 ya mergeado)
**Rama**: `r24-p5e-admin-auth`
**PR**: [#1642](https://github.com/shimano-arg/app-vendedores/pull/1642) — abierto, **NO mergeado**
**Worktree**: `.claude/worktrees/agent-afc9c00b3b387c130` (aislado)

## Alcance

Replicar visualmente los módulos ADMIN + AUTH + NOTIFICATIONS del legacy
(`index.html` §auth-overlay, §header user-menu, §notif-*) sobre el App
Shell moderno (R24 P5.B, #1636), reutilizando exclusivamente el
design-system Apple (`modern/apps/web/src/design-system`).

## Módulos migrados

### 1. `/login` — standalone legacy

- Overlay full-screen con `login-bg.jpg` + gradiente oscuro
  (`rgba(15,23,42,0.55)` → `0.65`), replica exacta del legacy.
- Card centrada (`min(420px, 96vw)`) con shadow apple, logo Shimano
  envuelto en un chip blanco, h1 "App Vendedores" + subtitulo guía,
  mostrando `next` como `code` inline.
- Form email+password con labels uppercase (Apple style), inputs 44px
  (tap target) y submit Apple blue pill 100% width.
- Botón "Usar cuenta sintética (solo dev)" visible si
  `isDevEmulator()`.
- Hint `pnpm staging:local:create-user` solo en dev.
- Link a `/politica-privacidad.html` (legacy, ya versionado).
- Preserva flujo auth: `signInWithEmailAndPassword` → `POST /api/session`
  con `idToken` → `router.replace(safeNext)` con sanitización de
  open-redirect (`//` prefix bloqueado).
- Preserva `data-testid`: `login-section`, `login-email`,
  `login-password`, `login-submit`, `login-synth`, `login-next`,
  `login-error`.
- Añade: `login-overlay`, `login-logo`, `login-form`, `login-privacy`.

### 2. `/admin` — dashboard cards

- Grid responsive `repeat(auto-fit, minmax(260px, 1fr))` con 5 cards:
  - **Usuarios** → `/admin/usuarios`
  - **Permisos** → `/admin/permisos`
  - **Notificaciones** → `/notifications`
  - **Configuración** (badge "Próximamente", disabled)
  - **Logs de operación** (badge "Próximamente", disabled)
- Cada card es un `<Card>` del DS con hover scale, link envolvente y
  Badge de estado.
- Alert verde "Sesión con rol admin reconocida (HTTP 200)" si el probe
  `GET /usuarios?limit=1` responde 200; naranja "No sos admin" si 403.
- `ErrorPanel` del Feedback component si el probe devuelve ≠ 200/403.
- Preserva el link alias a `/usuarios` y `/permisos` top-level al pie.
- `data-testid`: `admin-page`, `admin-cards`, `admin-card-usuarios`,
  `-permisos`, `-notificaciones`, `-config`, `-logs`, + `*-link` para
  los clicables.

### 3. `/usuarios` + detalle + nuevo + editar

- **Lista** (`/usuarios`): header con título + "Nuevo usuario" Apple
  pill. Card contenedora con buscador integrado en header (buscar por
  UID/email/nombre), tabla con headers uppercase y Badge por rol
  (admin=warning, vendedor=info, vde=success, reader=neutral), Badge
  por activo. Footer paginación con links `← Anterior` / `Siguiente →`.
- **Detalle** (`/usuarios/[uid]`): breadcrumb + header con nombre
  grande y email abajo + botón Editar Apple pill. Card "Identidad" con
  dl/dt/dd apple-style (dt uppercase, dd 14px).
- **Nuevo** (`/admin/usuarios/nuevo`): breadcrumb + Card "Datos" con
  form grid, labels uppercase, inputs 40px altura, submit primary +
  Cancelar.
- **Editar** (`/admin/usuarios/[uid]/editar`): idem + segunda Card
  "Zona peligrosa" con borde danger, submit destructive variant que se
  desactiva si ya está inactivo.
- Preserva **TODOS** los `data-testid` de #1629: `usuarios-page`,
  `-tabla`, `-total`, `-row-<uid>`, `-buscar`, `-nuevo`, `-prev`,
  `-next`, `usuario-detalle`, `-uid`, `-email`, `-rol`, `-vendor`,
  `-activo`, `-editar-link`; `usuarios-nuevo-page/form/uid/email/
  displayname/role/vendorkey/active/submit/error`; idem `editar-*`;
  `usuarios-desactivar-submit`.

### 4. `/permisos` — grid rol × recurso × acción

- Header con título + total + descripción.
- Card de filtros con dropdown "Recurso" (etiqueta uppercase) + botón
  "Filtrar" secondary.
- Grid de Cards por recurso (uno por grupo). Cada Card:
  - Title = nombre del recurso (capitalize) + subtitle "N permisos".
  - Tabla interna con headers uppercase, row con Badge por rol
    (orden: admin / vendedor / vde / reader) y Badge por scope (info
    "vendor-scoped" vs neutral "global").
- Preserva `data-testid` de #1629: `permisos-page`, `-total`, `-error`,
  `-filtro-recurso`, `-grupo-<recurso>`.
- Si no hay permisos para el filtro: Card con mensaje italic.

### 5. `/notifications` — panel apple + mark-read + badge

- Header con título + badge pill inline `${unread} sin leer` (fondo
  rojo claro) o "Todas al día" (neutral).
- Card de filtros segmentados: **Todas / No leídas (N)** como
  anchors-pill estilo iOS segmented control (`data-testid` =
  `notifications-filter-all` / `-unread`); + dropdowns state (queued/
  sent/failed/skipped) y channel (email/in_app/push).
- Flash alert `error` si Server Action falla + `success` si
  marcó leída OK.
- Banner R20 **preservado** (`data-test-id='notifications-banner'`,
  `data-unread-count`).
- Lista agrupada por fecha → una Card por grupo (Hoy / Ayer /
  YYYY-MM-DD), con `<ul>` interno y cada item:
  - Unread dot (rojo 10px) vs leído dot (gris).
  - Título + Badges state/channel.
  - Body (si existe).
  - Metadata linea: `type` code + target + intentos + hora UTC.
  - Si unread: form con Server Action
    `markNotificationReadAction` → `POST /notifications/:id/read`
    (endpoint R20 existente, idempotente). Preserva filtros via
    hidden inputs.
- Preserva `data-test-id` R20: `notifications-banner`,
  `notification-row`, `unread-dot`.
- Añade: `notifications-page`, `notifications-badge-inline`,
  `notifications-filter-{all,unread,state,channel}`,
  `notifications-mark-read-<id>`, `notifications-group-<bucket>`.

### 6. Catálogo

`/catalog` ya era un `permanentRedirect` a `/productos` (declarado
también en middleware). **No requiere cambios** en P5.E.

## Archivos modificados

| Archivo | Tipo |
| --- | --- |
| `modern/apps/web/app/login/page.tsx` | mod |
| `modern/apps/web/app/admin/page.tsx` | mod |
| `modern/apps/web/app/usuarios/page.tsx` | mod |
| `modern/apps/web/app/usuarios/[uid]/page.tsx` | mod |
| `modern/apps/web/app/admin/usuarios/nuevo/page.tsx` | mod |
| `modern/apps/web/app/admin/usuarios/[uid]/editar/page.tsx` | mod |
| `modern/apps/web/app/permisos/page.tsx` | mod |
| `modern/apps/web/app/notifications/page.tsx` | mod |
| `modern/apps/web/app/notifications/actions.ts` | **nuevo** |
| `modern/apps/web/e2e/login-visual.spec.ts` | **nuevo** |
| `modern/apps/web/e2e/admin-dashboard.spec.ts` | **nuevo** |
| `modern/apps/web/e2e/notifications-ui.spec.ts` | **nuevo** |
| `modern/apps/web/__tests__/admin.page.test.tsx` | ajuste |
| `modern/apps/web/__tests__/login.page.test.tsx` | ajuste |
| `modern/apps/web/__tests__/notifications.page.test.tsx` | ajuste |
| `modern/apps/web/__tests__/permisos.page.test.tsx` | ajuste |

## Componentes del design-system usados

- `Card` (con `title`, `subtitle`, `padded`, `footer` slots).
- `Button` (variants `primary`, `secondary`, `destructive`; sizes `sm`,
  `md`).
- `Badge` (variants `info`, `success`, `warning`, `danger`, `neutral`).
- Tokens: `colors`, `radius`, `shadow`, `spacing`, `typography`.
- CSS globals `.sv-table-wrap` para overflow mobile.
- `Alert` + `ErrorPanel` (del `app/components/Feedback.tsx`, preservados).

## Endpoints usados (sin cambios en backend)

- `GET /usuarios?q=&limit=&offset=` (R24 P1.A-i).
- `GET /usuarios/:uid` (R24 P1.A-i).
- `POST /usuarios` (Server Action `createUsuarioAction`).
- `PUT /usuarios/:uid` (Server Action `updateUsuarioAction`).
- `DELETE /usuarios/:uid` (Server Action `deactivateUsuarioAction`).
- `GET /permisos?resource=&limit=` (R14 §10).
- `GET /notifications?state=&channel=&type=` (R15 §9).
- `POST /notifications/:id/read` (R20 §11, nueva Server Action web
  `markNotificationReadAction`).
- `POST /api/session` (Next.js route, R20 Frente A).
- Firebase Auth emulator en dev (sin cambios).

## Tests

### Unit (vitest `@shimano/web`): **102/102 PASS**

Requiere `pnpm --filter @shimano/shared run build` antes (baseline).
Suite incluye:

- 3 unit tests pre-existentes ajustados por el rename visual
  (`admin.page.test.tsx`, `login.page.test.tsx`, `permisos.page.test.tsx`).
- Mocks añadidos a `notifications.page.test.tsx` (`next/headers`,
  `next/cache`, `next/navigation`) porque la page ahora propaga Bearer
  token + usa Server Action.

### E2E (Playwright, specs nuevos)

- `e2e/login-visual.spec.ts`: overlay + card + logo + form + privacy +
  parámetro `next`.
- `e2e/admin-dashboard.spec.ts`: 5 cards renderizan + navegación
  `/admin/usuarios` + warning no-admin.
- `e2e/notifications-ui.spec.ts`: filtros segmentados + badge pill +
  mark-read via API (endpoint idéntico al que usa la Server Action).

Specs E2E pre-existentes **sin tocar**: `usuarios.spec`,
`permisos.spec`, `notificaciones.spec`, `notifications-read.spec`,
`smoke-20-modulos.spec`.

### Verificaciones

- `pnpm --filter @shimano/web run typecheck` → clean.
- `pnpm --filter @shimano/web run lint` → 0 errors, 2 warnings
  pre-existentes en `RouteBoundary.tsx` + `error.tsx`.
- `pnpm --filter @shimano/web run build` (Next 16) → OK.
- `pnpm -r run lint` + `typecheck` workspace → OK.

Nota: `pnpm --filter @shimano/api run test` muestra 30 "failed
**suites**" (todos los tests por suite: 469/469 PASS) por error
"Failed to resolve entry for package `@shimano/shared`" — este fallo
es **pre-existente** al baseline `21c488df` (reproducido en HEAD
original). No es regresión del P5.E.

## Restricciones respetadas

- ✅ Solo tokens del design-system P5.B (no Tailwind, no libs UI
  nuevas).
- ✅ Flujo auth intacto (Firebase emulator + cookie `sv_token`
  HttpOnly).
- ✅ NO se tocó backend auth, middleware ni token handling.
- ✅ NO se tocaron módulos transaccionales ni comerciales (son P5.C/D).
- ✅ Password handling sin cambios (vía Firebase SDK).
- ✅ Todos los `data-testid` previos preservados.
- ✅ Commits atómicos con mensajes por módulo (5 feat + 2 test).

## Commits

1. `b217a875` — `feat(web): login legacy style con background Shimano + design system`
2. `f7e30128` — `feat(web): admin dashboard cards estilo Apple`
3. `e98142dd` — `feat(web): usuarios admin UI legacy style con design system`
4. `86277209` — `feat(web): permisos grid legacy con cards por recurso`
5. `dbf4bc8b` — `feat(web): notifications panel apple + mark-read + badge`
6. `7a011001` — `test(web): E2E P5.E login + admin + notifications UI`
7. `1c509c96` — `test(web): ajustar unit tests al rename visual P5.E`

## PR

[**#1642 — R24 P5.E: admin + auth + notifications legacy style**](https://github.com/shimano-arg/app-vendedores/pull/1642)

**Estado**: abierto, sin merge (según restricción). Pendiente:
corrida E2E contra staging local + revisión humana.
