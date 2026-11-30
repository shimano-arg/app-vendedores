# ADR-0001: Next.js App Router como frontend

- **Estado**: Aceptada
- **Fecha**: 2026-11-30
- **Decisores**: owner + tecnico Shimano AR
- **Vinculo**: Resolucion Consolidada N 3 Section 4.1
- **Supersede**: decision previa de usar React + Vite SPA

## Contexto

La app actual (`APP VENDEDORES/index.html`, ~37k lineas) es una PWA single-file
con Firestore `onSnapshot` como transporte de estado en tiempo real.
La modernizacion debe:

1. Preservar SEO irrelevante (es tool interna) pero mantener instalable como PWA.
2. Permitir renderizado en servidor para primera pantalla rapida (SSR) en mobile 3G.
3. Soportar interactividad rica (formularios, listas optimistas, drag-and-drop).
4. Convivir con un backend desacoplado (Hono) y PostgreSQL.
5. Permitir migracion progresiva (feature flag por ruta) sin big-bang.
6. Ejecutarse en Cloud Run con output `standalone` (imagen < 200 MB).

## Opciones consideradas

| Framework | SSR | RSC | Standalone | Ecosistema | Mobile dev | Learning curve |
|-----------|-----|-----|------------|------------|------------|----------------|
| **Next.js 16 App Router** | si | si | si | muy grande | mejor con Tailwind | media |
| Remix v2 / React Router 7 | si | parcial (RSC experimental) | si | mediano | ok | media |
| SolidStart | si | no (signals) | si | pequeno | ok | alta (Solid) |
| SvelteKit 2 | si | no | si | mediano | ok | alta (Svelte) |
| React + Vite (SPA actual) | no | no | n/a | grande | ok | baja | 

## Decision

Adoptamos **Next.js 16 App Router** con TypeScript strict.

## Justificacion

- **Server Components + Server Actions** reducen bundle cliente y permiten mover
  logica a Hono/Postgres manteniendo DX familiar.
- **Streaming + Suspense** mejora LCP sin re-escribir el modelo mental del equipo.
- **Standalone output** calza perfecto con Cloud Run (imagen minima).
- Ecosistema Vercel-compatible pero NO atado a Vercel: corremos en Cloud Run.
- El equipo ya trabaja con Next.js 16 en otro frontend interno (ver memory
  `project_shimano_sitioweb.md`), hay precedente operativo.
- Remix 2 es tecnicamente solido pero su fusion con React Router 7 tiene
  turbulencia (deprecations, docs dispersa) y RSC es inmaduro.
- SolidStart / SvelteKit implican reentrenar al equipo en un lenguaje distinto
  justo cuando el objetivo es migrar 37k lineas; costo-beneficio no cierra.

## Consecuencias

### Positivas
- RSC permite consultar Postgres (via Hono) sin exponer tokens al cliente.
- `fetch()` con tag-based revalidation reemplaza el uso ad-hoc de SWR/React Query
  para datos que cambian minuto a minuto (stock, pedidos).
- Mismo stack frontend que Shimano Fishing Website (reduce costo de contexto).

### Negativas
- Server Components tienen trampas (no pueden usar hooks, no serialize classes).
- `output: standalone` tiene bugs con pnpm workspaces al no copiar bien
  `node_modules` de workspace deps; mitigado en el Dockerfile copiando `.next/static`
  explicito.
- Upgrade Next 16 -> 17 puede romper APIs (ver historial de breaking changes).

## Mitigaciones

- Mantener cada pagina marcada con `'use client'` o default server, nunca mezclar
  implicitamente.
- CI-test de build standalone antes de merge a main.
- Pin de version exacta en `package.json` (no `^`) hasta estabilizar.
