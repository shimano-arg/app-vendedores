# Migración frontend React + Vite → Next.js — Inventario, clasificación y plan

- **Autor**: paquete ADR-0022 (branch `docs/adr-frontend-nextjs-20261130`).
- **Fecha**: 2026-11-30.
- **Autorización**: Mariano 2026-11-30 (ADR-0022).
- **ADR vinculante**: [ADR-0022](../adr/0022-frontend-nextjs.md). Supersede [ADR-0004](../adr/0004-frontend-react-typescript-vite.md).
- **Scope de este documento**: inventario de archivos del scaffold `frontend-new/` + clasificación (REUTILIZAR / ADAPTAR / MIGRAR / REEMPLAZAR / RETIRAR POST-PARIDAD / BLOQUEADO) + inventario `backend-new/` (sin cambios, confirma reutilización) + plan incremental + hosting recomendado + riesgos.

Este documento **NO ejecuta cambios de código**. Es inventario + plan. Los PRs de migración real siguen el plan fase por fase.

---

## 1. Resumen ejecutivo

| Clasificación | # archivos frontend-new | % |
|---|---|---|
| REUTILIZAR (1:1 o casi) | 12 | 35% |
| ADAPTAR (cambios menores Vite → Next.js) | 9 | 26% |
| MIGRAR (reescribir con App Router) | 7 | 21% |
| REEMPLAZAR (config no aplica) | 5 | 15% |
| RETIRAR POST-PARIDAD | 1 (+ `app2-dist/` 8 bundles) | 3% |
| BLOQUEADO | 0 | 0% |
| **Total frontend-new/** | **34** | **100%** |

| Scaffold | Estado | Clasificación |
|---|---|---|
| `backend-new/` (37 archivos, ADR-0018 Hono) | NO SE TOCA | REUTILIZAR mayoritariamente (Hono + Kysely + pg + Zod + Vitest + testcontainers compatibles con pnpm workspaces + Cloud Run — ADR-0016, ADR-0018, ADR-0019). |
| `app2-dist/` (8 bundles committed) | RETIRAR POST-PARIDAD | Artefacto de build Vite; se elimina cuando Next.js esté productivo y el legacy `index.html` no sirva más `/app2/`. |

**Esfuerzo total estimado migración frontend**: **10-15 agente-días** (2-3 semanas reales con validación mobile + CWV). Mariano aceptó.

**Riesgo principal**: boundary SSR/Client Components en App Router. Mitigación: adoptar Client Components por default inicialmente y optar RSC solo cuando aporta (listados grandes).

---

## 2. Inventario detallado — `frontend-new/`

### 2.1 Config files (raíz del subproyecto)

| Archivo | Clasificación | Razón | Acción concreta |
|---|---|---|---|
| `frontend-new/package.json` | REEMPLAZAR | Define deps Vite + scripts `vite build`. No aplica a Next.js. | Nuevo `apps/app-vendedores/web/package.json` con `next`, `@sentry/nextjs`, mantener `@tanstack/react-query`, `zod`, `react`, `react-dom` (sin `react-router-dom`). |
| `frontend-new/package-lock.json` | REEMPLAZAR | npm lockfile. ADR-0016 migra a pnpm. | Reemplazado por `pnpm-lock.yaml` a nivel monorepo. |
| `frontend-new/vite.config.ts` | REEMPLAZAR | Config Vite + rollup manualChunks + `base: '/app2/'`. | Reemplazado por `apps/app-vendedores/web/next.config.mjs` con `output: 'standalone'` + `basePath: '/app2'` (si aplica) + bundle analyzer. |
| `frontend-new/vitest.config.ts` | ADAPTAR | Vitest sigue igual; path aliases cambian (`@/` → `@app-vendedores/web/*`). | Mover a `apps/app-vendedores/web/vitest.config.ts`, actualizar paths. |
| `frontend-new/playwright.config.ts` | ADAPTAR | Playwright + Pixel 5 se preserva. Cambia `baseURL` + webServer command (`next build && next start` en vez de `vite preview`). | Mover + editar comando. |
| `frontend-new/tsconfig.json` | ADAPTAR | TS strict + paths. Quitar `types: ["vite/client"]`, agregar `"plugins": [{ "name": "next" }]`, cambiar `moduleResolution` a `bundler` (ya está) + agregar `.next/types/**` a `include`. | Reemplazar `extends` + types. |
| `frontend-new/biome.json` | REUTILIZAR | Config Biome compatible con Next.js. Solo actualizar `includes` para `app/**`. | Mover + ajustar paths. |
| `frontend-new/index.html` | REEMPLAZAR | Entry HTML de Vite. Next.js genera HTML server-side; no existe este archivo. | Eliminar. Metadata va en `app/layout.tsx` (Metadata API). |
| `frontend-new/.env.staging` | ADAPTAR | Vars `VITE_FIREBASE_*` → `NEXT_PUBLIC_FIREBASE_*`. Nota: esos valores son públicos por diseño (Firebase config web), seguros de commitear. | Renombrar env vars + mover. |
| `frontend-new/.gitignore` | REUTILIZAR | Patterns estándar. Agregar `.next/`, `.turbo/`, `next-env.d.ts`. | Merge con `apps/app-vendedores/web/.gitignore`. |
| `frontend-new/.github/workflows/frontend-ci.yml` | MIGRAR | Workflow usa `npm ci` + `vite build`. | Reescribir a `pnpm --filter @app-vendedores/web build/test/typecheck`. Nuevo archivo `.github/workflows/frontend-nextjs-ci.yml`. |
| `frontend-new/README.md` | ADAPTAR | Describe Vite + GitHub Pages + `app2-dist/`. Actualizar a Next.js + Cloud Run + pnpm. | Reescritura del README con nuevo stack. |

### 2.2 Entry points (`src/main.tsx`, `src/App.tsx`)

| Archivo | Clasificación | Razón | Equivalente Next.js |
|---|---|---|---|
| `src/main.tsx` | MIGRAR | `createRoot` + `<BrowserRouter basename="/app2">` + `<QueryClientProvider>` + `initVitals('boot')`. En Next.js, el entry es `app/layout.tsx` (Server Component) + un Client Component `providers.tsx` que envuelve `QueryClientProvider`. | `app/layout.tsx` + `app/providers.tsx` ("use client"). |
| `src/App.tsx` | MIGRAR | `<Routes>` + `<Route element={<Shell />}>` + lazy imports por ruta. | App Router: `app/(dashboard)/layout.tsx` (Shell) + `app/(dashboard)/stock/page.tsx` + `app/(dashboard)/pedidos/page.tsx` + `app/loading.tsx` + `app/error.tsx` + `app/not-found.tsx`. |

### 2.3 Routes (`src/routes/*.tsx`)

| Archivo | Clasificación | Razón | Equivalente Next.js |
|---|---|---|---|
| `src/routes/stock.tsx` | MIGRAR | Componente de ruta React Router. Usa `useSearchParams`, `useQuery` TanStack, `useState`, `useEffect`. Formulario con cardCode + sku. Lógica React se preserva; solo cambia el *shell* de routing. | `app/(dashboard)/stock/page.tsx` como Client Component (`'use client'`). La lógica interna (useQuery, useState, formulario, breakdown rows) se **COPIA 1:1**. `useSearchParams` de React Router → `useSearchParams` de `next/navigation`. |
| `src/routes/pedidos.tsx` | MIGRAR | Similar: Client Component React + TanStack Query + modal detalle. | `app/(dashboard)/pedidos/page.tsx` como Client Component. Lógica copiada 1:1. `useSearchParams` reemplazo mínimo. |
| `src/routes/_404.tsx` | MIGRAR | Route de 404 con React Router `<Link>`. | `app/not-found.tsx` (convención Next.js App Router). Reemplazar `<Link to="/stock">` por `next/link`. |
| `src/routes/index.tsx` | RETIRAR POST-PARIDAD | Barrel re-export para lazy imports (`export { default as PedidosRoute }`). No se usa en Next.js (file-routing). | Eliminar al mergear scaffold Next.js. |

### 2.4 Components (`src/components/*.tsx`)

| Archivo | Clasificación | Razón | Equivalente Next.js |
|---|---|---|---|
| `src/components/Shell.tsx` | ADAPTAR | Shell mobile-first (header + nav + Outlet). Usa `NavLink` + `Outlet` de React Router. Lógica visual se preserva. | Convertir a layout: `app/(dashboard)/layout.tsx`. `<Outlet />` → `{children}`. `NavLink` → componente custom `<NavItem>` que usa `usePathname()` de `next/navigation` para `isActive`. Styles 1:1. |
| `src/components/ErrorBoundary.tsx` | ADAPTAR | Classe React. Captura `ApiError`, `ApiValidationError`, `NetworkError`, `NotAuthenticatedError` + muestra mensaje humanizado. | **Reutilizar la clase** para errores client-side (dentro de Client Components). Adicionalmente crear `app/error.tsx` (convención Next.js server + client bubble) que use la misma función `humanize()`. |
| `src/components/Loading.tsx` | REUTILIZAR | Componente puro CSS + spinner + TableSkeleton. Sin dependencias. | Copia 1:1 a `apps/app-vendedores/web/components/Loading.tsx`. También se puede usar como `app/loading.tsx` (convención). |

### 2.5 Libs (`src/lib/*.ts`)

| Archivo | Clasificación | Razón | Acción |
|---|---|---|---|
| `src/lib/api.ts` | REUTILIZAR | Cliente HTTP puro (fetch + Zod parse + envelope). Zero dependencies específicas de Vite. **Compatible 1:1 con Next.js Client Components**. | Copia 1:1 a `apps/app-vendedores/web/lib/api.ts`. Idealmente mover a `packages/api-client` para reuso cross-app futuro. |
| `src/lib/auth.ts` | REUTILIZAR | Helper `getIdTokenForced` + `NotAuthenticatedError`. Puro. | Copia 1:1 a `apps/app-vendedores/web/lib/auth.ts`. |
| `src/lib/firebase.ts` | ADAPTAR | Define `API_BASE_URL` como constante hardcoded `http://localhost:8080`. Lee `window.firebase` del app1. | Cambiar a `process.env.NEXT_PUBLIC_API_BASE_URL` (seguro: URL pública). `window.firebase` sigue siendo client-side only — agregar guard `typeof window !== 'undefined'` (ya está) + marcar como Client Component helper. |
| `src/lib/vitals.ts` | ADAPTAR | PerformanceObserver nativo LCP/INP/CLS → `window.__CWV__`. | Reemplazar por `useReportWebVitals()` de `next/web-vitals` (API oficial Next.js que hooks LCP/INP/CLS/FCP/TTFB sin PerformanceObserver manual). Alternativa: preservar el archivo actual e inicializar en `app/providers.tsx` (Client Component). |

### 2.6 Contracts (`src/contracts/*.ts`)

| Archivo | Clasificación | Razón | Acción |
|---|---|---|---|
| `src/contracts/common.ts` | REUTILIZAR | Zod schemas puros (CardCode, SkuCode, Pagination, PageInfo, ApiErrorEnvelope, `apiOkEnvelope`). Zero Vite dependencies. | **Mover a `packages/contracts/common.ts`** y compartirlo con `apps/api` (Hono). Ambos consumen `@shimano/contracts`. Esto elimina el placeholder que hoy duplica en `frontend-new/` + `backend-new/`. |
| `src/contracts/get-stock.ts` | REUTILIZAR | Schema Zod del endpoint. | Mover a `packages/contracts/get-stock.ts`. |
| `src/contracts/get-pedidos.ts` | REUTILIZAR | Schema Zod del endpoint. | Mover a `packages/contracts/get-pedidos.ts`. |

### 2.7 Styles (`src/styles/*.css`)

| Archivo | Clasificación | Razón | Acción |
|---|---|---|---|
| `src/styles/tokens.css` | REUTILIZAR | Variables CSS (paleta Shimano `#d80012`, spacing, radius, font). Soporta `prefers-color-scheme: dark`. | Copia 1:1 a `apps/app-vendedores/web/styles/tokens.css`. Importado en `app/layout.tsx`. |
| `src/styles/global.css` | ADAPTAR | Reset + shell + buttons + loading + error. CSS clases `.shell__header`, `.shell__nav`, `.btn-zonas`, `.loading`, `.error-boundary`. | Copia + minor ajustes de scope (Next.js no tiene concepto `/app2/`-only). |

### 2.8 Tests (`tests/`)

| Archivo | Clasificación | Razón | Acción |
|---|---|---|---|
| `tests/e2e/smoke.spec.ts` | ADAPTAR | Playwright smoke sobre `/app2/stock` + `/app2/pedidos`. | Cambiar expectativas de ruta si `basePath` se mantiene `/app2` (lo ideal durante paridad). Comando preview cambia a `next start`. |
| `tests/unit/Shell.test.tsx` | ADAPTAR | Testing Library + `<MemoryRouter>` + `<Routes>`. | Reemplazar `MemoryRouter` por `next-router-mock` o testear el layout directamente envolviendo con un `NavigationContext` stub. Alternativa simpler: testear el componente `Shell` extraído sin dependencia de routing. |
| `tests/unit/ErrorBoundary.test.tsx` | REUTILIZAR | Testing Library + ErrorBoundary + throw. Zero dependencia routing. | Copia 1:1. |
| `tests/unit/setup.ts` | REUTILIZAR | Setup Testing Library + jest-dom. | Copia 1:1. |

---

## 3. Inventario `backend-new/` (confirma reutilización)

**Status: NO SE TOCA** en esta ADR ni en los PRs de migración frontend. Hono es backend único (ADR-0018). La integración a pnpm monorepo + Cloud Run queda cubierta por F6 (ADRs 0016 + 0019).

Compatibilidad verificada:

| Pieza | Ubicación hoy | Clasificación | Nota |
|---|---|---|---|
| Hono 4.6.14 | `backend-new/apps/api/*` | REUTILIZAR | Compatible pnpm workspaces + Cloud Run standalone (Dockerfile pendiente, cubierto por AI-F6-10a/b). |
| Kysely 0.27.4 | `backend-new/infra/db/*` | REUTILIZAR | OK. |
| pg 8.13.0 | `backend-new/infra/db/pool.ts` | REUTILIZAR | OK. |
| Zod 3.23.8 | `backend-new/shared/contracts/*` | REUTILIZAR | **Mover a `packages/contracts/`** (comparte con frontend Next.js). |
| Vitest + testcontainers | `backend-new/tests/*` | REUTILIZAR | OK. |
| node-pg-migrate 7.9.0 | `backend-new/db/schema/*` | REUTILIZAR | OK. ADR-0017 adopta Cloud SQL PG. |
| wrapper-firebase.ts | `backend-new/apps/api/wrapper-firebase.ts` | REUTILIZAR (opcional) | Hedge contra ADR-0019 delays; permite seguir desplegando como CF Gen 2 si Cloud Run tarda. |

**Total 37 archivos backend-new/**: todos REUTILIZAR salvo migración a `packages/contracts/` (3 archivos movidos). Cero reescritura.

---

## 4. Diseño del monorepo objetivo (recordando sección 5.3 resolución Mariano)

```
app-vendedores/                      # repo root (mantiene nombre actual)
├── apps/
│   ├── app-vendedores/
│   │   └── web/                     # Next.js (migrado desde frontend-new/)
│   │       ├── app/                 # App Router
│   │       │   ├── layout.tsx
│   │       │   ├── providers.tsx    # 'use client' QueryClient + Vitals
│   │       │   ├── not-found.tsx
│   │       │   ├── error.tsx
│   │       │   └── (dashboard)/     # Route Group
│   │       │       ├── layout.tsx   # Shell (header + nav)
│   │       │       ├── stock/page.tsx
│   │       │       └── pedidos/page.tsx
│   │       ├── components/
│   │       ├── lib/
│   │       ├── styles/
│   │       ├── middleware.ts        # auth guard server-side
│   │       ├── next.config.mjs      # output: 'standalone' + basePath
│   │       ├── package.json
│   │       └── tsconfig.json
│   ├── api/                         # Hono (desde backend-new/)
│   │   ├── src/...
│   │   ├── Dockerfile
│   │   └── package.json
│   ├── workers/                     # TBD (crons, triggers SAP sync post-ADR-0019 híbrido)
│   └── app-reclamos/                # NO SE TOCA (preservado)
├── packages/
│   ├── contracts/                   # Zod schemas (compartido Hono + Next.js)
│   ├── ui/                          # componentes compartidos (Loading, buttons) — TBD
│   ├── domain/                      # modelos de dominio puros — TBD
│   ├── validation/                  # validadores compartidos — TBD
│   └── config/                      # tsconfig/eslint/biome bases — TBD
├── database/
│   └── schema/                      # SQL migrations (desde backend-new/db/)
├── infrastructure/
│   └── terraform/                   # IaC (ADR-0021)
├── tests/                           # tests cross-cutting
├── scripts/                         # scripts governance + perf (mantienen)
├── docs/                            # ADRs + runbooks + engineering docs (este archivo)
├── legacy/                          # index.html + app.bundle.js + src/ (preservar)
├── pnpm-workspace.yaml              # ADR-0016
├── package.json                     # root
└── pnpm-lock.yaml
```

**Preservación explícita**:
- `apps/app-reclamos/`: NO SE TOCA (proyecto independiente productivo, Vercel).
- `legacy/`: contiene el CRM `index.html` productivo. Se mueve ahí al terminar migración completa (fuera del scope de este plan).
- `frontend-new/` y `backend-new/`: **permanecen en su lugar actual hasta paridad validada**. No se borran en los PRs iniciales de migración; se mueven/retiran en PR final de cleanup.

---

## 5. Hosting Next.js (sección 5.4 resolución Mariano)

### 5.1 Recomendación: Cloud Run con build `standalone`

**Pros:**
- Alinea con ADR-0019 (Cloud Run como runtime backend) → **mismo pipeline Docker + Cloud Build + VPC connector + IAM + Secret Manager**.
- `next build` con `output: 'standalone'` genera un `.next/standalone/` listo para Docker con dependencias mínimas (≤ 50 MB imagen final).
- Soporta todas las features Next.js (middleware, RSC, Route Handlers, Server Actions) sin restricciones de plataforma.
- Observability unificada con `@sentry/nextjs` + OTel (ADR-0020).
- Billing predecible (Cloud Run billing por request, min-instances=1 ~USD 10-20/mes en escala Shimano).

**Setup (fases):**
1. `apps/app-vendedores/web/Dockerfile` multi-stage: `deps` → `builder` (`next build`) → `runner` (imagen distroless con `.next/standalone`).
2. `.github/workflows/frontend-cloud-run-deploy.yml` builds + pushes a Artifact Registry + `gcloud run deploy`.
3. Terraform (ADR-0021) define servicio Cloud Run `app-vendedores-web-prod` + `-staging` + dominio mapping.
4. Pre-requisitos: AI-F6-10a (Cloud Run staging) ya cubre backend; crear **AI-F6-10d (nuevo)** si Mariano quiere auth separado para frontend Cloud Run prod. Costo ~+USD 10-20/mes adicional.

### 5.2 Alternativas evaluadas sin recomendar

**A) Firebase App Hosting**: servicio de Google que sí soporta Next.js SSR nativamente. Beneficios: CDN global + preview channels + integración Firebase Auth directa. **Verificar compat con `output: 'standalone'`** en PoC antes de descartar o adoptar. Puede ser alternativa simplificadora si funciona.

**B) Firebase Hosting + rewrites → Cloud Run**: hospedar estáticos en Firebase Hosting (CDN) y rewrite dynamic routes a servicio Cloud Run. Ventaja: CDN robusto en estáticos. Desventaja: dos recursos a mantener + rewrites complejos para App Router.

**C) GitHub Pages (status quo ADR-0004)**: Next.js soporta `output: 'export'` para sitios 100% estáticos, pero **pierde** middleware + Server Actions + Route Handlers + Image optimization. **Descartada** porque anula la razón de adoptar Next.js.

### 5.3 NO recomendado por default: Vercel

- Vercel es el soporte nativo original de Next.js y el DX es excelente.
- Sin embargo, la organización ya invierte en GCP (ADR-0019 Cloud Run, Cloud SQL ADR-0017, Secret Manager, IAM). Agregar otro proveedor cloud rompe el modelo de blast radius unificado + compliance + Terraform.
- **Dejar como fallback explícito** si hay bloqueos operativos serios con Cloud Run (no se anticipan).

---

## 6. Plan incremental de migración (fases ordenadas)

Cada fase es un PR independiente, revisable, con tests + CWV check. `frontend-new/` permanece productivo durante todas las fases hasta la paridad validada.

### Fase M1 — Scaffold Next.js vacío (1-2 agente-días)

**Scope:** crear `apps/app-vendedores/web/` con Next.js 15 + App Router + TS strict + Biome + Vitest + Playwright. Monta `/app2/stock` placeholder y `/app2/pedidos` placeholder (literal "Hola Next.js").

**Entregables:**
- `apps/app-vendedores/web/package.json` con deps.
- `apps/app-vendedores/web/next.config.mjs` con `output: 'standalone'`, `basePath: '/app2'` (mantiene URL durante paridad).
- `apps/app-vendedores/web/app/layout.tsx` + `app/providers.tsx`.
- `apps/app-vendedores/web/app/(dashboard)/stock/page.tsx` + `pedidos/page.tsx` placeholders.
- `.github/workflows/frontend-nextjs-ci.yml`.
- Dockerfile para Cloud Run (no se deploya aún).

**Gate:** `pnpm --filter web build` compila + Playwright smoke sobre `next start`.

### Fase M2 — Packages compartidos (1 agente-día)

**Scope:** mover `src/contracts/*` de `frontend-new/` y `backend-new/shared/contracts/*` a `packages/contracts/` single source. Ambos scaffolds siguen compilando (temporalmente los proxyean o se retiran los placeholders cuando `apps/api` adopte `@shimano/contracts`).

**Gate:** `pnpm --filter api test` sigue PASS. `pnpm --filter web build` sigue PASS. Zod schemas únicos.

### Fase M3 — Libs REUTILIZAR (1 agente-día)

**Scope:** copiar `src/lib/api.ts`, `src/lib/auth.ts`, `src/lib/firebase.ts` (adaptado), `src/lib/vitals.ts` (adaptado) a `apps/app-vendedores/web/lib/`. Usar `useReportWebVitals` de `next/web-vitals` en `app/providers.tsx`.

**Gate:** unit tests de libs pasan. `next build` ok.

### Fase M4 — Shell + Loading + ErrorBoundary + estilos (2 agente-días)

**Scope:**
- Copiar `src/components/Loading.tsx` 1:1.
- Adaptar `src/components/Shell.tsx` → `app/(dashboard)/layout.tsx` con `usePathname()`.
- Copiar `src/components/ErrorBoundary.tsx` + crear `app/error.tsx` client-side con la misma `humanize()`.
- Copiar `src/styles/tokens.css` + `global.css`. Importar en `app/layout.tsx`.

**Gate:** tests unitarios de Shell migran y pasan. CWV (CLS) ≤ 0.1 en smoke local.

### Fase M5 — Página Stock completa (2-3 agente-días)

**Scope:** migrar `src/routes/stock.tsx` a `app/(dashboard)/stock/page.tsx` como Client Component. Preservar lógica TanStack Query + formulario + table rows + formula visible.

**Gate:** paridad visual mobile + Playwright compara contra legacy Vite.

### Fase M6 — Página Pedidos completa (2-3 agente-días)

**Scope:** migrar `src/routes/pedidos.tsx` a `app/(dashboard)/pedidos/page.tsx`. Preservar formulario + lista cards + modal detalle líneas.

**Gate:** paridad visual mobile + Playwright smoke.

### Fase M7 — Middleware auth server-side (1-2 agente-días)

**Scope:** crear `apps/app-vendedores/web/middleware.ts` que intercepta todas las rutas `/app2/*` y valida sesión Firebase (via cookie o header). Si no auth → redirect `/` legacy login.

**Gate:** tests middleware + E2E flow login → `/app2/stock`.

### Fase M8 — Sentry + OTel (1-2 agente-días)

**Scope:** integrar `@sentry/nextjs` (ADR-0020). Config `sentry.client.config.ts` + `sentry.server.config.ts` + `instrumentation.ts`. PII sanitizer `beforeSend`.

**Gate:** errores en Client + Middleware aparecen en Sentry staging.

### Fase M9 — Cloud Run deploy (1-2 agente-días)

**Scope:** Dockerfile build + push + `gcloud run deploy`. Terraform `google_cloud_run_v2_service` + domain mapping. Pre-requisito: AI-F6-10 autorizado o nuevo AI-F6-10d para frontend.

**Gate:** staging URL responde + CWV targets ADR-0015 cumplidos sobre Pixel 5 / 4G.

### Fase M10 — Paridad validada + retirada scaffold Vite (0.5 agente-días)

**Scope:**
- Validar paridad funcional stock + pedidos Next.js vs Vite (manual + Playwright).
- Switch producción: `firebase.json` hosting `app2-staging` deja de servir `app2-dist/` y el tráfico `/app2/` apunta a Cloud Run Next.js (via rewrite o cutover total).
- Retirar `frontend-new/` + `app2-dist/` del repo en PR final de cleanup.
- ADR-0004 queda formalmente Superseded (ya marcado en el PR actual).

**Gate:** 7 días operativos sin regresiones + Mariano firma retirada.

**Total:** 10-15 agente-días (M1-M10).

---

## 7. Estimación de esfuerzo por módulo

| Módulo | Archivos involucrados | Clasificación predominante | Esfuerzo estimado |
|---|---|---|---|
| Config + scaffold Next.js | 7 archivos nuevos | nuevo | 1-2 agente-días (M1) |
| Contracts compartidos | 3 archivos movidos | REUTILIZAR | 1 agente-día (M2) |
| Libs (api, auth, firebase, vitals) | 4 archivos | 2 REUTILIZAR + 2 ADAPTAR | 1 agente-día (M3) |
| Shell + Loading + ErrorBoundary + estilos | 5 archivos | 2 REUTILIZAR + 3 ADAPTAR | 2 agente-días (M4) |
| Página Stock | 1 archivo + 1 route Next.js | MIGRAR | 2-3 agente-días (M5) |
| Página Pedidos | 1 archivo + 1 route Next.js + modal | MIGRAR | 2-3 agente-días (M6) |
| Middleware auth | 1 archivo nuevo | nuevo | 1-2 agente-días (M7) |
| Sentry + OTel | 3-4 archivos de config | nuevo | 1-2 agente-días (M8) |
| Cloud Run deploy + Terraform | Dockerfile + CI + tf | nuevo | 1-2 agente-días (M9) |
| Paridad + retirada scaffold | 34 archivos eliminados + 8 bundles | RETIRAR POST-PARIDAD | 0.5 agente-días (M10) |
| **Total** | — | — | **10-15 agente-días** |

---

## 8. Clasificación por dominio (cuando aplique en fases futuras post-piloto)

El scaffold actual (ADR-0013 piloto solo-lectura) cubre 2 dominios: stock + pedidos. En fases futuras aparecerán más. La clasificación proyectada:

| Dominio | Status en scaffold | Clasificación migración futura |
|---|---|---|
| Stock | **En scaffold** (`stock.tsx`) | MIGRAR (plan M5) |
| Pedidos | **En scaffold** (`pedidos.tsx`) | MIGRAR (plan M6) |
| Clientes | Legacy-only | Nuevo módulo Next.js — scope F7+ |
| Lista de espera | Legacy-only | Nuevo módulo — scope F7+ |
| Stock asignado | Legacy-only | Nuevo módulo — scope F7+ |
| Buyer / órdenes | Legacy-only | Nuevo módulo — scope F7+ |
| Forecast | Legacy-only | Nuevo módulo — scope F8+ |
| Facturación | Legacy-only | Nuevo módulo — scope F7+ |
| Rutas / reparto | Legacy-only | Nuevo módulo — scope F7+ |
| Reportes | Legacy-only | Nuevo módulo — scope F8+ |
| Administración | Legacy-only | Nuevo módulo — scope F8+ |

Todos los dominios nuevos se implementarán directo en Next.js (no se re-scaffoldea Vite).

---

## 9. Riesgos y mitigaciones

| Riesgo | Severidad | Mitigación |
|---|---|---|
| **Boundary Server/Client Components mal entendido** → errors en runtime | P1 | Default: todas las páginas iniciales son `'use client'`. Introducir RSC solo cuando aporta (listados grandes con streaming). Capacitación interna 1-2h al empezar M1. |
| **Bundle Next.js supera budget ADR-0011 shell 150 KB gzip** | P2 | `@next/bundle-analyzer` en CI. Dynamic imports para páginas pesadas. Server Components reducen client bundle (opt-in gradual). |
| **Cloud Run cold start > targets CWV ADR-0015** | P2 | `min-instances=1` (AI-F6-10b cubre ~USD 10-20/mes). Build `standalone` + imagen distroless. Smoke CWV en cada deploy. |
| **TanStack Query hydration mismatch en Client Components** | P3 | Next.js + TanStack doc oficial: `HydrationBoundary` + `dehydrate`. Documentar pattern en M3. |
| **Firebase Auth client-only no funciona en middleware server-side** | P1 | Dos opciones evaluadas en M7: (a) cookie `__session` firmada en login (ya existe en legacy, reutilizar); (b) verificar ID token en middleware vía JWKS sin SDK Firebase. PoC antes de M7. |
| **Migración Playwright `baseURL` + webServer rompe tests CI** | P3 | Fase M1 adapta el config + ejecuta smoke antes de avanzar. |
| **`@sentry/nextjs` vs `@sentry/react` conflicto durante coexistencia** | P3 | Hasta M8, Vite scaffold mantiene `@sentry/react` si lo tenía; Next.js adopta `@sentry/nextjs` desde M8. Después de M10 solo queda `@sentry/nextjs`. |
| **Next.js 15 inmaduro o breaking** | P2 | Fallback a Next.js 14 LTS si surge bug bloqueante. Reversión rápida (`package.json` + rebuild). |
| **Esfuerzo real supera 15 agente-días** | P2 | Fases son revisables de a una; Mariano puede pausar en cualquier gate M-x. Scaffold Vite permanece operativo durante toda la migración. |
| **Regresiones CWV mobile 4G vs Vite scaffold actual** | P1 | ADR-0015 vinculante. Script `measure-vitals.js` (adaptado desde `measure-vitals-app2.js`) corre en cada PR; falla si LCP > 2.5s, INP > 200ms, CLS > 0.1. |

---

## 10. Reconciliación AI-xx (apéndice)

### 10.1 Contexto

El reporte `F6_ADRS_REPORT.md` original (del paquete F6 ADRs D-07..D-12) introdujo autorizaciones nombradas `AI-07`, `AI-08-a/b/c`, `AI-10-a/b/c`, `AI-11-a/b/c`, `AI-12-a/b/c`. Estas **colisionaban** con los `AI-07` y `AI-08` ya definidos en `F_DEC_REGISTRO_DECISIONES_UNIFICADO.md` (sección 4).

La nota preexistente del F-DEC (sección 4, 2026-11-30) ya anticipaba el renombrado a `AI-F6-07a..AI-F6-12c`, pero **marcaba como pendiente de aplicar**.

### 10.2 Aplicación

Como parte de este paquete ADR-0022 (2026-11-30):

- **`F6_ADRS_REPORT.md` actualizado** con renames en línea:
  - `AI-07` → `AI-F6-07`
  - `AI-08-a` → `AI-F6-08a`
  - `AI-08-b` → `AI-F6-08b`
  - `AI-08-c` → `AI-F6-08c`
  - `AI-10-a` → `AI-F6-10a`
  - `AI-10-b` → `AI-F6-10b`
  - `AI-10-c` → `AI-F6-10c`
  - `AI-11-a` → `AI-F6-11a`
  - `AI-11-b` → `AI-F6-11b`
  - `AI-11-c` → `AI-F6-11c`
  - `AI-12-a` → `AI-F6-12a`
  - `AI-12-b` → `AI-F6-12b`
  - `AI-12-c` → `AI-F6-12c`

- **Nota de reconciliación agregada** al preámbulo de `F6_ADRS_REPORT.md`.

- **`F_DEC_REGISTRO_DECISIONES_UNIFICADO.md` sección 4** actualizado: la nota de reconciliación pasa de "pendiente" a **"APLICADA 2026-11-30"**.

- **`AI-01..AI-08` originales del F-DEC se preservan intactos**. No hay ambigüedad hacia adelante.

### 10.3 Nueva AI potencialmente necesaria para esta ADR

- **AI-F6-10d (nuevo, propuesto)**: Cloud Run prod + staging para `apps/app-vendedores/web` Next.js. Impacto: +USD 10-20/mes. Gate: pre-fase M9 del plan de migración. **Requiere firma Mariano**.

---

## 11. Verificación del plan

El plan se considera **completo y revisable** cuando:

1. Este documento (`docs/engineering/migration-frontend-nextjs-plan.md`) está mergeado a main.
2. ADR-0022 está mergeado a main con Status `Accepted` (firma Mariano).
3. ADR-0004 está marcado `Superseded by ADR-0022`.
4. El inventario de este doc se chequea contra el scaffold real `frontend-new/` — no hay archivo del scaffold sin clasificar.
5. F6 report y F_DEC están reconciliados con el rename AI-F6-xx aplicado.

Verificación operativa (al comenzar la migración en PRs separados fase M1..M10):

- Cada fase M-x es un PR independiente con gate funcional + CWV.
- Scaffold Vite permanece productivo hasta M10.
- `backend-new/` (Hono) permanece intacto durante toda la migración frontend.

---

## 12. Referencias

- [ADR-0022](../adr/0022-frontend-nextjs.md) — Frontend principal Next.js (vinculante).
- [ADR-0004](../adr/0004-frontend-react-typescript-vite.md) — React + Vite (Superseded).
- [ADR-0011](../adr/0011-bundle-budget.md) — Bundle budget (vinculante).
- [ADR-0013](../adr/0013-piloto-solo-lectura-stock-pedidos.md) — Piloto solo lectura (scope preservado).
- [ADR-0014](../adr/0014-backend-typescript-node-modular.md) — Backend TS modular.
- [ADR-0015](../adr/0015-mobile-first-core-web-vitals.md) — Mobile-first + CWV (vinculante).
- `Desktop/RESPUESTAS/MODERNIZACION_MASTER/F6_ADRS_REPORT.md` — Paquete F6 ADRs D-07..D-12 (post-reconciliación).
- `Desktop/RESPUESTAS/MODERNIZACION_MASTER/F_DEC_REGISTRO_DECISIONES_UNIFICADO.md` — Registro decisiones unificado (sección 4 reconciliación).
- `Desktop/RESPUESTAS/MODERNIZACION_MASTER/RESOLUCION_CONSOLIDADA_v1_2026-11-30.md` — Autorización 2026-11-30.
