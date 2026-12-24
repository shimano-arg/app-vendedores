# Shimano App Vendedores - Scaffold Next.js + Hono + PostgreSQL

Scaffold **local** y **no productivo** para la modernizacion de la App
Vendedores Shimano. Cumple la Resolucion Consolidada N 3 Section 4.1
(vinculante al 2026-11-30): Next.js App Router como frontend,
Hono como backend desacoplado, PostgreSQL como persistencia objetivo.

> **No ejecutar deploys desde este scaffold.** No contiene secrets ni se
> conecta a produccion. Vive aislado en
> `RESPUESTAS/MODERNIZACION_MASTER/nextjs_scaffold/`.

---

## Arquitectura

```
                          +---------------------------+
                          |   Cloud Run (web)         |
                          |   Next.js 16 standalone   |
                          |   :3000                   |
                          +-----------+---------------+
                                      | fetch (RSC)
                                      v
+-------------+           +---------------------------+
|  Navegador  | --HTTPS-->|   Cloud Run (api)         |
|  (vendedor) | <--SSE----|   Hono 4 + Zod            |
+-------------+           |   :8787                   |
                          +-----+---------------+-----+
                                |               |
                           Kysely+pg       Pub/Sub /
                                |          Scheduler
                                v               |
                  +--------------------------+  |
                  |  Cloud SQL PostgreSQL 16 |  |
                  |  shimano_vendedores      |  |
                  |  (private IP)            |  |
                  +-----+--------------------+  |
                        |                       |
                        | LISTEN/NOTIFY         |
                        +----------------->-----+   (SAP sync jobs,
                                                     Firestore sync bridge)
```

Packages:

| Workspace | Rol | Puerto local |
|-----------|-----|--------------|
| `apps/web`         | Next.js 16 App Router (SSR + RSC)       | 3000 |
| `apps/api`         | Hono backend tipado                     | 8787 |
| `packages/db`      | Kysely schema + migrations + cliente pg | n/a  |
| `packages/shared`  | Zod schemas compartidos web/api         | n/a  |
| `infra/docker`     | Dockerfiles multi-stage + docker-compose| n/a  |
| `infra/terraform`  | HCL Cloud Run + Cloud SQL (sin apply)   | n/a  |
| `adrs/`            | ADR-0001 a ADR-0006 (decisiones)        | n/a  |

---

## Arranque local

### Requisitos
- Node.js >= 20.11.0
- pnpm >= 9.0.0 (via `corepack enable`)
- **Postgres local**: una de dos opciones:
  - **Opcion A (default, user-space)**: `embedded-postgres` — binarios PG 19 que viajan
    como dev-dep en `node_modules`. No requiere admin ni Docker. Elegida por R10 S8.
  - **Opcion B (alternativa)**: Docker Desktop + `docker compose up postgres`.
    Requiere instalador privilegiado; omitir si `where.exe docker` no resuelve.

### Pasos (Opcion A — sin Docker, sin admin)

```powershell
# 1. Instalar dependencias (primera vez)
cd modern/
pnpm install

# 2. Copiar variables de entorno
Copy-Item .env.example .env.local

# 3. Arrancar Postgres local (bloquea esta terminal; Ctrl+C para parar)
#    Primer boot: initdb + createDatabase shimano_vendedores (~20s).
#    Boots posteriores: ~1s.
pnpm pg:start

# 4. En OTRA terminal: aplicar migraciones + seed dev
pnpm db:migrate

# 5. Arrancar api + web en paralelo (hot reload) — tercera terminal
pnpm dev

# Al terminar: Ctrl+C sobre pg:start o `pnpm pg:stop` desde otra terminal.
```

### Pasos (Opcion B — Docker, si esta instalado)

```powershell
# 3. Levantar Postgres local via Docker
docker compose -f infra/docker/docker-compose.local.yml up -d postgres

# 4. Aplicar migraciones + seed dev
pnpm db:migrate

# 5. Arrancar api + web en paralelo (hot reload)
pnpm dev
```

Abrir:
- http://localhost:3000       (Next.js web)
- http://localhost:8787/health (Hono api health)

### Levantar TODO en docker

```powershell
docker compose -f infra/docker/docker-compose.local.yml up -d --build
```

Una vez levantado:

```powershell
# migraciones dentro del contenedor api
docker compose -f infra/docker/docker-compose.local.yml exec api sh -c "cd /app && node packages/db/dist/migrate.js"
```

### Bajar entorno

```powershell
docker compose -f infra/docker/docker-compose.local.yml down          # mantiene volumen Postgres
docker compose -f infra/docker/docker-compose.local.yml down -v       # borra datos
```

---

## Tests

```powershell
# Tests por workspace
pnpm --filter @shimano/shared test
pnpm --filter @shimano/api    test
pnpm --filter @shimano/web    test

# O todos a la vez
pnpm test
```

Cobertura inicial:
- `packages/shared`: 5 suites Zod (vendedor, cliente, pedido, linea, stock).
- `apps/api`: 3 suites endpoints (/health, /vendedor/:id, POST /pedidos).
- `apps/web`: 1 suite Home + Link + heading smoke.

---

## Ambientes

Ver [`adrs/ADR-0005-ambientes.md`](./adrs/ADR-0005-ambientes.md) para la matriz
completa. Resumen:

| Env | GCP project | Cloud SQL | Cloud Run | Gate |
|-----|-------------|-----------|-----------|------|
| dev | `shimano-crm-dev` | f1-micro | 0..3 | PR open |
| test | `shimano-crm-test` | f1-micro | 0..3 | PR passing |
| staging | `shimano-crm-staging` | 2-7680 | 1..10 | merge main |
| prod | `<project-id>` | 4-15360 HA | 2..50 | approval owner + CTO |

Variables validadas con Zod en `apps/api/src/env.ts` (fail-fast al boot).

---

## Infraestructura (Terraform)

```powershell
cd infra/terraform
terraform init
terraform plan  -var-file=dev.tfvars    # SOLO plan. NO apply.
```

**Importante**: el `apply` NO esta autorizado en este scaffold. Para pasar a
staging/prod, revisar los ADR + obtener OK explicito de owner + CTO.

Costos estimados (USD/mes, region `southamerica-east1`, nov 2026):

| Env | Cloud SQL | Cloud Run | Total aprox |
|-----|-----------|-----------|-------------|
| dev | 9 | 0-3 | **~12** |
| test | 9 | 5 | **~14** |
| staging | 55 | 25 | **~80** |
| prod (HA) | 220 | 60 | **~295** |

Fuente: `outputs.tf::estimated_monthly_usd`. Revalidar con calculadora GCP.

---

## ADRs

1. [ADR-0001](./adrs/ADR-0001-nextjs-app-router.md): Next.js App Router
2. [ADR-0002](./adrs/ADR-0002-hono-backend.md): Hono como backend
3. [ADR-0003](./adrs/ADR-0003-postgresql.md): PostgreSQL 16 objetivo
4. [ADR-0004](./adrs/ADR-0004-monorepo-pnpm.md): Monorepo pnpm
5. [ADR-0005](./adrs/ADR-0005-ambientes.md): Dev/test/staging/prod matrix
6. [ADR-0006](./adrs/ADR-0006-realtime-replacement.md): LISTEN/NOTIFY + SSE

---

## Restricciones del scaffold

- **No ejecutar** `pnpm install`, `docker build`, `terraform apply` como parte
  de la entrega.
- **No conectar** con repos reales (ni `APP VENDEDORES`, ni GCP prod).
- **No duplicar** datos reales: fixtures y seeds usan nombres neutros
  (Vendedor 1, Cliente A, SKU-DEMO-001).
- **No subir** este scaffold al repo de la app actual: vive aislado.

---

## Que falta para ser productivo

Ver `NEXTJS_SCAFFOLD_REPORT.md` (un nivel arriba) seccion "Que falta".
