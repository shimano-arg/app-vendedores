# ADR-0004: Monorepo con pnpm workspaces

- **Estado**: Aceptada
- **Fecha**: 2026-11-30
- **Decisores**: owner

## Contexto

Necesitamos compartir codigo entre `apps/web` (Next.js), `apps/api` (Hono) y
otros packages (`shared` con Zod schemas, `db` con Kysely).

## Opciones consideradas

| Tool | Build cache | pnpm compatible | Config overhead | Scaling repos |
|------|-------------|-----------------|------------------|-----|
| **pnpm workspaces** | no (usar Nx/Turbo encima) | nativo | minimo | OK para 2 apps |
| Turborepo | si remoto | si | medio | OK, ganancia con 5+ apps |
| Nx | si remoto | si | alto (configuracion generators) | mejor con 10+ apps |
| Lerna (legacy) | no | si | medio | no recomendado 2026 |

## Decision

Adoptamos **pnpm workspaces puro** sin orquestador en el scaffold.
Dejamos la puerta abierta a agregar Turborepo cuando haya 3+ apps o el build
total exceda 60s en CI.

## Justificacion

- Para 2 apps + 2 packages, el overhead de Turbo/Nx no se paga.
- pnpm ya es el package manager obligatorio por `packageManager` field;
  cambiar a npm/yarn seria downgrade.
- `pnpm -r --filter` permite ejecucion paralela y por workspace: cubre
  el 80% de los casos de Turbo.
- `workspace:*` protocolo es standard: los packages internos resolven
  simbolicamente sin publicar.

## Consecuencias

### Positivas
- Zero-config: `pnpm install` desde root arma todo.
- Deduplicacion automatica de dependencias (ahorra ~500 MB en `node_modules`).
- Fast install con `--offline` y `--frozen-lockfile=false` (para dev).

### Negativas
- No hay cache de build remoto (cada CI build es full).
- No hay dependency graph explicito (podemos introducir ciclos sin aviso).

## Mitigaciones

- `pnpm ls --filter <pkg>... -r` detecta deps circulares.
- Agregar Turborepo `pipeline` cuando el test CI supere 2 min.
