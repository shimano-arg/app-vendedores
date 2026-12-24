# ADR-0022: Frontend principal — Next.js + React + TypeScript strict + App Router

- **Status**: Proposed (requiere firma formal en PR; decisión ya autorizada por Mariano 2026-11-30).
- **Fecha**: 2026-11-30
- **Decisor**: Mariano (owner técnico — decisión vinculante tomada 2026-11-30).
- **Autor**: paquete ADR Next.js + inventario migración (rama `docs/adr-frontend-nextjs-20261130`).
- **Supersede**: **ADR-0004** (Frontend React + TypeScript + Vite bajo `/app2/`). ADR-0004 queda marcado `Superseded by ADR-0022` una vez mergeado este PR.
- **Relacionado**:
  - ADR-0011 (bundle budget) — se mantiene como criterio de aceptación.
  - ADR-0013 (piloto solo-lectura stock + pedidos) — se mantiene el scope; cambia el framework de delivery.
  - ADR-0014 (backend TS modular) / ADR-0018 (Hono) — el backend NO cambia; Hono sigue siendo la fuente única de reglas de negocio.
  - ADR-0015 (mobile-first + Core Web Vitals) — targets intactos; Next.js debe cumplirlos igual que Vite.
  - ADR-0016 (pnpm workspaces monorepo) — Next.js se integra como `apps/app-vendedores/web`.
  - ADR-0019 (Cloud Run) — hosting Next.js propuesto sobre Cloud Run con build `standalone`.
  - ADR-0020 (Sentry + OTel) — Next.js integrará `@sentry/nextjs` oficial.

---

## Contexto

### Qué cambió

El 2026-11-30 Mariano tomó una **decisión vinculante**: el frontend principal del nuevo CRM Shimano va a ser **Next.js + React + TypeScript strict + App Router**, reemplazando el stack React + Vite scaffoldeado por ADR-0004 bajo `/app2/`.

Acepta explícitamente el **esfuerzo adicional** de migrar el scaffold React + Vite existente (`frontend-new/`, 34 archivos ya commiteados en `main`) a Next.js. La decisión queda registrada en `Desktop/RESPUESTAS/MODERNIZACION_MASTER/RESOLUCION_CONSOLIDADA_v1_2026-11-30.md` (sección "Orden de ejecución 2026-11-30" + mensaje de Mariano de ese día autorizando la migración frontend).

### Motivación de la decisión

ADR-0004 (2026-11-26) eligió **React + Vite** priorizando:
1. Convivencia simple con el legacy `index.html` del root.
2. Deploy estático via GitHub Pages sin pipeline extra.
3. Zero SSR por tratarse de app post-login.

Cuatro días después, la organización tomó decisiones nuevas que cambian el contexto que motivó ADR-0004:
- **ADR-0016** adopta pnpm workspaces monorepo. El concepto de "subproyecto `frontend-new/` committed" se reemplaza por `apps/*` + `packages/*`.
- **ADR-0019** adopta Cloud Run como runtime backend, y abre la puerta a Cloud Run como hosting frontend con build standalone (Node server detrás de Cloud Run).
- **F6 ADRs completas (0016-0021)** definen un stack TO-BE empresarial donde IaC (Terraform), observability (Sentry + OTel), y DB (Cloud SQL PG) son first-class. En ese contexto, el frontend amerita el mismo nivel de arquitectura: **Next.js** da Server Components, Route Groups, Middleware, Server Actions opcionales, instrumentación oficial, y Link/Image/Fonts con optimización automática.
- Mariano decidió explícitamente aceptar la curva + migración para **invertir en arquitectura empresarial** vs minimizar esfuerzo short-term.

### Scaffold existente (no se descarta)

En `main` hoy (post-F0.12):
- `frontend-new/` — 34 archivos React 18 + TS strict + Vite 5 + TanStack Query v5 + Zod 3 + React Router v6 + Playwright + Vitest. `base=/app2/`.
- `backend-new/` — 37 archivos Hono 4 + Kysely + pg + Zod + Vitest + testcontainers (ADR-0018). **NO SE TOCA** en esta ADR — Hono sigue siendo backend.
- `app2-dist/` — 8 bundles committed (artefacto de build Vite). **SE RETIRA POST-PARIDAD**.

El inventario de clasificación de qué archivos de `frontend-new/` reutilizar, adaptar, migrar, reemplazar o retirar vive en `docs/engineering/migration-frontend-nextjs-plan.md` (parte de este PR).

### Problema explícito que resuelve Next.js sobre Vite

| Capacidad | Vite (ADR-0004) | Next.js (ADR-0022) |
|---|---|---|
| Routing | React Router v6 manual, `BrowserRouter basename="/app2"`, lazy imports + Suspense a mano | App Router file-based con Route Groups, Parallel Routes, Intercepting Routes; soporte nativo loading/error/not-found |
| Data fetching | TanStack Query v5 + apiFetch helper + Zod parse manual en cliente | TanStack Query en Client Components + opcional `fetch` RSC con cache primitives + Zod en Server Actions |
| Metadata / `<head>` | Manual en cada ruta via `useEffect` | Metadata API declarativa por ruta |
| Imágenes / fuentes | `<img>` manual, fonts via CSS @import | `<Image>` optimizada (cuando aplique) + `next/font` (CLS-safe) |
| Middleware auth | Guard component en React (`NotAuthenticatedError`) | `middleware.ts` corre pre-render, puede redirect server-side (menos flash) |
| Bundle splitting | `rollupOptions.manualChunks` manual | App Router auto-splittea por segment + parallel routes |
| Observability | `web-vitals` manual (`src/lib/vitals.ts`) | `@sentry/nextjs` wraps middleware + RSC + API routes + reporta CWV al endpoint oficialmente |
| Error boundaries | `ErrorBoundary` React a mano | `error.tsx` + `global-error.tsx` + `not-found.tsx` nativos por segment |
| SSR / Streaming | No | Opt-in RSC + Suspense streaming (ayuda LCP ADR-0015) |
| Hosting | Estático Pages (BrowserRouter requiere 404.html duplicado) | Cloud Run standalone o Vercel; routing server-side resuelve rutas sin truco |

Vite sigue siendo excelente para librerías + apps 100% client. El CRM Shimano, sin embargo, va a tener en Fase 7+:
- Flujos autenticados con RBAC fino (vendedor, VDI, gerente, admin) → middleware server-side es más robusto.
- Páginas con listados grandes (clientes, pedidos abiertos, waitlist) donde streaming RSC mejora LCP.
- Export reports (PDF, Excel) donde Server Actions o Route Handlers reemplazan CFs ad-hoc.
- Integración observability empresarial donde `@sentry/nextjs` entrega más valor out-of-the-box.

---

## Alternativas consideradas

| Opción | Pros | Contras | Decisión |
|---|---|---|---|
| **A) Next.js 15 + App Router** (recomendada) | Server/Client hybrid, routing robusto file-based, middleware server-side, Metadata API, `@sentry/nextjs` oficial, Vercel + Cloud Run + self-hosted supported. React 19 compat. | Hosting más complejo que estático. Curva de aprendizaje App Router (RSC + Client Components boundaries). Migración ~10-15 agente-días desde scaffold Vite. | **ELEGIDA**. Mariano autorizó 2026-11-30. |
| B) Next.js 14 LTS + App Router | App Router estable, React 18, docs maduras, menos cambios breaking que 15. | Pierde ventajas de React 19 (Actions API, useOptimistic, mejoras compiler). Migración futura a 15 inevitable. | Fallback si Next.js 15 muestra bugs bloqueantes en piloto. |
| C) **React + Vite** (status quo ADR-0004) | Ya scaffoldeado. Zero migración. Deploy estático simple. | No cumple ambición arquitectónica Mariano 2026-11-30. Features de Next.js (middleware, RSC, Metadata, Image) requieren ingeniería manual con costos acumulados. | **Rechazada explícitamente por Mariano**. Supersede. |
| D) Remix / React Router v7 (Framework mode) | Mismo spirit (SSR + file routing). Loaders/Actions. Buena DX. | Comunidad menor, Vercel-first mindshare de Next.js supera. Menos integraciones empresariales Sentry + Cloud Run bien documentadas. | Descartada. |
| E) SvelteKit / SolidStart | Mejor runtime perf en algunos bench. | Equipo + ecosistema React pierden valor acumulado. Reescribir componentes. | Descartada. |
| F) Angular / Vue / Nuxt | Stacks fuera del ecosistema React del equipo. | Gran costo onboarding. | Descartadas. |

### Por qué Next.js sobre React + Vite (explícito)

Mariano priorizó **arquitectura empresarial** sobre **esfuerzo short-term**:

1. **Routing file-based + Route Groups** sustituye código manual de `App.tsx` + Suspense + ErrorBoundary wrappers por convención de archivos (`app/(auth)/pedidos/page.tsx`, `loading.tsx`, `error.tsx`, `not-found.tsx`).
2. **Middleware server-side** permite enforcement de RBAC antes de renderizar (no hay flash de contenido). El scaffold Vite hace la guardia en React con `NotAuthenticatedError` → siempre hay render parcial antes.
3. **Metadata API** cumple ADR-0015 CWV mejor (fonts, OG, theme-color declarativos, sin layout shift).
4. **`@sentry/nextjs`** cubre middleware + RSC + Route Handlers + Client Components con una sola config. En Vite hay que integrar `@sentry/react` + handler manual por CF/API.
5. **Streaming SSR opt-in** mejora LCP en listados grandes (pedidos, waitlist). ADR-0015 targets siguen vinculantes.
6. **Hosting Cloud Run con standalone build** alinea con ADR-0019 (runtime unificado backend + frontend). Mismo pipeline Dockerfile + Cloud Build + VPC connector.
7. **Interoperabilidad con backend Hono (ADR-0018)**: Next.js **NO** duplica reglas de negocio. Toda lógica de dominio vive en `apps/api` (Hono + domains + repos). El frontend consume via HTTP + Zod validator (igual que hoy en `frontend-new/src/lib/api.ts`). Server Actions de Next.js, si se usan, son solo adapter thin que llama al API Hono, nunca escribe lógica de pedidos/stock/reservas.

---

## Decisión

### Stack formal

| Capa | Tecnología | Nota |
|---|---|---|
| Framework | **Next.js 15.x** (estable actual). Fallback: 14 LTS si 15 muestra bugs bloqueantes. | App Router. Turbopack dev. |
| Runtime React | React 18.3.x inicial; migración a React 19 cuando Next.js 15 + `@sentry/nextjs` + TanStack Query estables en 19. | |
| Lenguaje | TypeScript 5.x strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUnusedLocals`, `noImplicitReturns`). | Mismo tsconfig base que `frontend-new/`. |
| Router | Next.js App Router (file-based). | Route Groups + loading/error/not-found por segment. |
| Data fetching | TanStack Query v5 en Client Components; `fetch` con `cache: 'no-store'` o Route Handlers para RSC (si/cuando se use RSC). | TanStack reutilizado 1:1 del scaffold. |
| Validación runtime | Zod 3. Schemas compartidos con `apps/api` via `packages/contracts`. | Reutiliza `frontend-new/src/contracts/*`. |
| Styling | CSS Modules + tokens CSS vars (o Tailwind si equipo lo prefiere; decisión aparte). Mantener paleta Shimano `#d80012`. | Reutiliza `frontend-new/src/styles/tokens.css`. |
| Testing unit | Vitest + Testing Library React. | Mismo runner que hoy. Reutiliza tests. |
| Testing E2E | Playwright + Pixel 5 viewport. | Reutiliza `playwright.config.ts` (cambia `baseURL` + webServer command). |
| Lint / format | Biome 2.5.6 (extends root `biome.json`). | Igual que scaffold. |
| Observability | `@sentry/nextjs` con PII sanitizer + OTel SDK vendor-neutral (ADR-0020). `web-vitals` opt-in. | |
| Auth | Firebase Auth (sin cambios). Middleware verifica cookie/token server-side. Reutiliza helper `getIdTokenForced`. | |
| Hosting | **Cloud Run** (`output: 'standalone'` Dockerfile + Cloud Build pipeline). ADR-0019 alineado. | Alternativa: Firebase App Hosting (verificar compat) o Firebase Hosting rewrites → Cloud Run. **NO Vercel** por default. |

### Boundary con backend Hono

**Regla no negociable (resolución Mariano 2026-11-30 sección "No duplicar reglas de negocio"):**

- Toda lógica de dominio (reservas, stock, BO/ASIG, cobranza, waitlist, SAP sync) vive en **`apps/api` (Hono)**.
- Next.js consume via HTTP + Zod validator.
- Server Actions de Next.js, si se usan, SOLO orquestan: llaman al API Hono y propagan la respuesta. No ejecutan queries contra Cloud SQL ni escriben Firestore.
- Zod schemas en `packages/contracts` son la fuente única; `apps/api` y `apps/app-vendedores/web` los importan.

### Scope de esta ADR

Esta ADR **autoriza el framework** y **supersede ADR-0004**. No autoriza aún:
- Infraestructura Cloud Run para Next.js (pendiente AI-10-b si aplica al frontend).
- Dominio propio (api.shimano.*, app.shimano.*).
- Decisión styling definitiva (CSS Modules vs Tailwind) — se resuelve en PR aparte post-scaffold.
- Decisión React 19 cutover — se resuelve cuando Next.js 15 + Sentry estables.

---

## Compliance con decisiones previas

| Decisión / ADR | Impacto Next.js | Status |
|---|---|---|
| ADR-0011 bundle budget | Next.js respeta el budget. Chunks por segment + Server Components reducen client bundle. **Target shell inicial ≤ 150 KB gzipped igual que ADR-0004.** | Se verifica en CI. |
| ADR-0013 piloto solo-lectura | Scope intacto (stock + pedidos read-only). Solo cambia el framework de entrega. | OK. |
| ADR-0015 mobile-first + CWV | Targets vinculantes (LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1). Next.js Metadata + `next/font` + `<Image>` *ayudan*; no son excusa para incumplir. | Script `scripts/perf/measure-vitals-app2.js` se adapta al nuevo preview URL. |
| ADR-0016 pnpm workspaces | Next.js vive como `apps/app-vendedores/web`. Depende de `packages/contracts` + `packages/ui`. | Compatible. |
| ADR-0018 Hono backend | Boundary estricto: Next.js no duplica lógica. Hono sigue siendo fuente única. | Regla no negociable. |
| ADR-0019 Cloud Run | Next.js standalone build + Dockerfile + mismo pipeline Cloud Build. | AI-10 cubre backend; AI-10-d (nuevo) cubrirá frontend Next.js si el hosting es Cloud Run. |
| ADR-0020 Sentry + OTel | `@sentry/nextjs` reemplaza `@sentry/react`. Config beforeSend PII sanitizer compartida con backend. | Compatible. |
| C01-C11 decisiones | Ninguna C01-C11 es incompatible con Next.js (son policy, no framework). | OK. |

---

## Consecuencias

### Positivas

- **Arquitectura empresarial**: routing + middleware + metadata + observability nativos.
- **DX**: file-based routing + TypeScript strict + `@sentry/nextjs` dev-only panel + Turbopack dev rápido.
- **SEO (opcional)**: aunque el CRM es post-login, páginas como landing, login, recovery pueden ser indexables si/cuando aplique.
- **Streaming RSC** mejora LCP en listados grandes.
- **Hosting unificado Cloud Run** alinea frontend + backend (ADR-0019) — mismo pipeline, mismo VPC connector, mismo Secret Manager.
- **Migración desde React + Vite scaffold tiene alta reutilización** (componentes puros, contratos Zod, tests Vitest, Playwright config, tokens CSS, libs api/auth): ver `docs/engineering/migration-frontend-nextjs-plan.md`.

### Negativas

- **Migración desde scaffold Vite** cuesta ~10-15 agente-días (ver estimación por módulo en el plan de migración). Mariano aceptó.
- **Curva App Router**: Server Components vs Client Components boundary requiere disciplina (`'use client'` consciente).
- **Hosting más complejo**: Cloud Run con standalone build vs GitHub Pages estático. Dockerfile + Cloud Build + región + VPC connector + IAM nuevos.
- **Bundle base Next.js** es mayor que Vite shell puro. Respetar ADR-0011 bundle budget requiere disciplina (dynamic imports, Client Components mínimos).
- **Doble frontend durante la transición**: `frontend-new/` (Vite) sigue presente hasta validar paridad en Next.js; luego se retira (`RETIRAR POST-PARIDAD`).

### Deuda identificada / seguimiento

- **Decisión styling definitiva** (CSS Modules vs Tailwind): ADR separada o resolución en primer PR de scaffold Next.js. Default: CSS Modules + tokens (menor cambio del scaffold Vite).
- **React 19 cutover**: cuando Next.js 15 + `@sentry/nextjs` + TanStack estén estables en React 19.
- **Decisión final hosting**: Cloud Run standalone (recomendado), Firebase App Hosting (verificar compat `output: 'standalone'`), Firebase Hosting rewrite → Cloud Run (alternativa). Ver `docs/engineering/migration-frontend-nextjs-plan.md` sección "Hosting".
- **SPA fallback `app2-dist/`**: se retira post-paridad; preserve hasta que `apps/app-vendedores/web` Next.js esté productivo.
- **ADR-0011 bundle budget para Next.js**: los límites se mantienen numéricamente; los checkers (`vite build --report`) se reemplazan por `next build` + `@next/bundle-analyzer`.

---

## Verificación

1. `pnpm --filter @app-vendedores/web build` compila con `next build` output standalone sin errores.
2. `pnpm --filter @app-vendedores/web test` corre Vitest + Testing Library sobre `tests/unit/`.
3. `pnpm --filter @app-vendedores/web test:e2e` corre Playwright contra `pnpm --filter @app-vendedores/web start` (mobile Pixel 5).
4. `.github/workflows/frontend-nextjs-ci.yml` corre typecheck + Biome + test + build por PR.
5. `scripts/perf/measure-vitals.js` (sucesor de `measure-vitals-app2.js`) mide CWV sobre preview; falla si LCP > 2.5s, INP > 200ms, CLS > 0.1.
6. `pnpm --filter @app-vendedores/web analyze` (`@next/bundle-analyzer`) verifica ADR-0011 bundle budget.
7. Zod schemas compartidos: `packages/contracts/*` consumido tanto por `apps/api` (Hono) como por `apps/app-vendedores/web` (Next.js).
8. **Verificación de boundary (ADR-0018 compliance)**: `grep` en `apps/app-vendedores/web/` no debe tener imports directos de `pg`, `kysely`, `firebase-admin`, `@google-cloud/*`. Todo pasa por `fetch` al API Hono.

---

## Autorización

- **Mariano**, 2026-11-30: **AUTORIZA** Next.js como framework principal del frontend nuevo, aceptando el esfuerzo adicional de migración desde el scaffold React + Vite (ADR-0004).
- **Registro**: `Desktop/RESPUESTAS/MODERNIZACION_MASTER/RESOLUCION_CONSOLIDADA_v1_2026-11-30.md` + mensaje de instrucciones 2026-11-30 autorizando este paquete ADR + inventario.
- **Supersede formal de ADR-0004**: una vez que este PR mergee a `main`, ADR-0004 se actualiza con `Status: Superseded by ADR-0022 (2026-11-30)`.

---

## Referencias

- ADR-0004 — Frontend React + TypeScript + Vite (SUPERSEDED por esta ADR).
- ADR-0011 — Bundle budget (compatible, numéricamente intacto).
- ADR-0013 — Piloto solo lectura (scope intacto).
- ADR-0014 / ADR-0018 — Backend TS modular / Hono (boundary estricto).
- ADR-0015 — Mobile-first + CWV (targets vinculantes).
- ADR-0016 — pnpm workspaces (integración monorepo).
- ADR-0019 — Cloud Run (hosting target).
- ADR-0020 — Sentry + OTel (`@sentry/nextjs` oficial).
- `docs/engineering/migration-frontend-nextjs-plan.md` — Inventario de clasificación del scaffold `frontend-new/` + plan incremental de migración.
- `Desktop/RESPUESTAS/MODERNIZACION_MASTER/F6_ADRS_REPORT.md` — Paquete ADRs D-07..D-12 relacionados.
- `Desktop/RESPUESTAS/MODERNIZACION_MASTER/RESOLUCION_CONSOLIDADA_v1_2026-11-30.md` — Autorización 2026-11-30.
