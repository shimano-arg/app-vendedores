# ADR-0002: Hono como backend HTTP

- **Estado**: Aceptada
- **Fecha**: 2026-11-30
- **Decisores**: owner
- **Vinculo**: Resolucion Consolidada N 3 Section 4.1
- **Relacionado**: ADR-0001 (Next.js), ADR-0003 (Postgres)

## Contexto

El backend actual son Cloud Functions Firebase (CFs) que:
- Exponen endpoints HTTP (ej. `syncSapOrdersToApp`, `promoteAutoConfirm`).
- Escuchan triggers Firestore (`onSnapshot` server-side).
- Integran SAP Service Layer.

Para la modernizacion queremos un backend:
1. Desacoplado del frontend (ADR-0001).
2. Framework-agnostico (no atado a Firebase).
3. Portable: Cloud Run hoy, Fly.io / Render manana si cambia proveedor.
4. Tipado, con validacion runtime (Zod) nativa.
5. Rapido en cold start (Cloud Run min_instances=0 en dev/test).

## Opciones consideradas

| Framework | Cold start | Tipado | Middleware | Bundle size | Compatibilidad Cloud Run |
|-----------|-----------|--------|------------|-------------|--------------------------|
| **Hono 4** | ~40ms | excelente (generic context) | si | ~15 KB | si (Node + Bun + Edge) |
| Fastify 5 | ~90ms | bueno (pino, zod plugin) | si | ~120 KB | si |
| Express 5 | ~70ms | pobre (@types/*) | si | ~60 KB | si |
| Elysia (Bun) | ~20ms | excelente | si | ~30 KB | no nativo en Cloud Run (Bun base image) |
| Next.js API routes | - | bueno | limitado | - | atado a Next |

## Decision

Adoptamos **Hono 4.x con `@hono/node-server`**.

## Justificacion

- Hono se disena para edge runtimes con cold-start minimo, pero corre identico
  en Node. Nos deja opcion a migrar a Cloudflare Workers / Deno Deploy sin
  reescribir rutas.
- Validacion con `@hono/zod-validator` reusa el mismo schema que el frontend
  (package `@shimano/shared`). Sin duplicacion de contratos.
- API minimalista (fetch-like) facil de testear: `app.request(url, init)` no
  necesita servidor levantado.
- Hono explicitamente soporta pnpm workspaces y `tsx watch`.

## Consecuencias

### Positivas
- Mismo lenguaje (TS) que el frontend; contratos compartidos.
- Cold start rapido permite escalar a 0 en dev/test y ahorrar ~USD 20/mes.
- Testing sin side-effects (no sockets abiertos durante tests unitarios).

### Negativas
- Ecosistema mas chico que Express/Fastify: plugins como rate-limit avanzado
  o OpenAPI mas inmaduros.
- `@hono/zod-validator` devuelve 400 con payload no customizable; necesitamos
  wrapper si queremos formato uniforme.

## Mitigaciones

- Wrappear `zValidator` con un error handler que aplique el formato
  `{ error, details, requestId }` uniforme.
- Para OpenAPI usar `@hono/zod-openapi` (acepta mismos schemas).
