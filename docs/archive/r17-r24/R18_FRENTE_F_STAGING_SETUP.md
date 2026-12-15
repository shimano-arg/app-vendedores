# R18 Frente F — Staging Moderno Dockerfiles Setup

**Versión:** 1.0 (2026-12-01)
**Scope:** R18 §18 — Dockerfiles reproducibles para staging local (NO deploy productivo)

---

## Prerequisitos

### Hardware mínimo recomendado (local dev)

```
CPU: 4 cores (2+ asignados a Docker)
RAM: 8 GB (4+ asignado a Docker)
Disk: 10 GB libres (para imágenes + volúmenes)
```

### Software instalado

```bash
# Docker Desktop (Windows/Mac) o Docker Engine (Linux)
docker --version
# Esperado: Docker version 24.0+

# Docker Compose (incluido en Desktop)
docker-compose --version
# Esperado: Docker Compose version 2.20+

# Curl para health checks (opcional)
curl --version
```

### No requerido (R18 §18 restricción)

- ✗ Docker Desktop instalación obligatoria (instrucciones solo, opcional ejecutar).
- ✗ Cloud SQL contratado.
- ✗ Cloud Run productivo.
- ✗ Terraform apply.

---

## Estructura Dockerfiles

### 1. `modern/apps/api/Dockerfile`

**Propósito:** API Hono backend (Node.js).

**Stages:**
- Builder: Node 20-alpine, pnpm, compile TS → JS.
- Runtime: Node 20-slim, solo artefactos necesarios.

**Tamaño estimado:** ~400 MB (runtime layer).

**Health endpoint:** `GET http://localhost:3001/-/health`

**Variables de entorno esperadas:**
```
NODE_ENV=production
PORT=3001
DATABASE_URL=postgresql://postgres:change_me_local_only@postgres:5432/app_db
FIREBASE_PROJECT_ID=placeholder  (override en produção)
FIREBASE_PRIVATE_KEY=placeholder (override en produção)
API_SECRET=change_me_local_only  (override en produção)
```

### 2. `modern/apps/web/Dockerfile`

**Propósito:** Web Next.js frontend.

**Stages:**
- Builder: Node 20-alpine, pnpm, Next.js build (output: standalone).
- Runtime: Node 20-slim, server.js + .next/static.

**Tamaño estimado:** ~300 MB (runtime layer).

**Health endpoint:** `GET http://localhost:3000/api/health`

**Variables de entorno:**
```
NODE_ENV=production
PORT=3000
NEXT_TELEMETRY_DISABLED=1
NEXT_PUBLIC_API_BASE=http://api:3001  (default dentro docker-compose)
```

**Requisito:** `next.config.js` debe tener `output: 'standalone'`.

### 3. `modern/packages/db/Dockerfile.migrations`

**Propósito:** Ejecutar migraciones PostgreSQL (one-shot).

**Propiedades:**
- Basado en Node 20-alpine + drizzle-kit.
- Corre `npm run migrate` → aplica 001-032.
- Termina tras completar (restart: 'no' en docker-compose).

**Espera:** Que PostgreSQL esté healthy antes de ejecutar.

**Variables de entorno:**
```
DATABASE_URL=postgresql://postgres:change_me_local_only@postgres:5432/app_db
NODE_ENV=production
```

---

## Uso Local: `docker-compose.staging.yml`

### Levantando el stack

```bash
# 1. Ir al repo root
cd /path/to/app-vendedores

# 2. Build + start (primera vez ~5-10 min)
docker-compose -f docker-compose.staging.yml up --build

# Esperado en logs:
#   app-staging-postgres    | database system is ready to accept connections
#   app-staging-migrations  | Running migrations...
#   app-staging-api         | Server running on http://0.0.0.0:3001
#   app-staging-web         | ▲ Next.js started on http://0.0.0.0:3000
```

### Health checks

Esperar a que todos los servicios reporten healthy:

```bash
# En otra terminal:
docker-compose -f docker-compose.staging.yml ps

# Esperado:
#   app-staging-postgres    healthy
#   app-staging-migrations  exited (0)
#   app-staging-api         healthy
#   app-staging-web         healthy
```

### Verificación manual

```bash
# 1. API health
curl -sI http://localhost:3001/-/health
# Esperado: HTTP/1.1 200 OK

# 2. Web health
curl -sI http://localhost:3000/api/health
# Esperado: HTTP/1.1 200 OK

# 3. Web home
curl http://localhost:3000/ | head -20
# Esperado: HTML con meta tags Next.js

# 4. Database conectividad
docker exec app-staging-postgres psql -U postgres -c "SELECT version();"
```

---

## Variables de entorno y placeholders

### Local Staging (docker-compose.yml)

```yaml
environment:
  DATABASE_URL: postgresql://postgres:change_me_local_only@postgres:5432/app_db
  API_SECRET: change_me_local_only
```

**Significado:** Estos valores solo para desarrollo local. JAMAS en producción.

### Override de variables

```bash
# Método 1: Archivo .env.staging (creado localmente, .gitignore)
DATABASE_URL=postgresql://user:pass@host:5432/db \
  docker-compose -f docker-compose.staging.yml up

# Método 2: Variables de entorno shell
export DATABASE_URL=...
docker-compose -f docker-compose.staging.yml up

# Método 3: Archivo .env en repo root
# (docker-compose lo lee automáticamente, si existe)
```

**Production notes:**
- Cloud SQL: formato `postgresql://[user:password@]host[:port]/database`
- Secrets: usar Secret Manager o HashiCorp Vault (nunca env plaintext).
- SSL/TLS: requiere `?sslmode=require` en DATABASE_URL.

---

## Health checks y readiness

### API (Hono)

**Endpoint:** `GET /-/health`

**Respuesta esperada:**
```json
{
  "status": "ok",
  "timestamp": "2026-12-01T12:00:00Z",
  "uptime": 60.123
}
```

**En docker-compose:**
```yaml
healthcheck:
  test: ['CMD', 'curl', '-f', 'http://localhost:3001/-/health']
  interval: 30s
  timeout: 5s
  retries: 3
  start_period: 10s
```

### Web (Next.js)

**Endpoint:** `GET /api/health`

**Respuesta esperada:**
```json
{
  "status": "ok",
  "environment": "production"
}
```

**En docker-compose:**
```yaml
healthcheck:
  test: ['CMD', 'curl', '-f', 'http://localhost:3000/api/health']
```

### PostgreSQL

**Comando:** `pg_isready -U postgres -h localhost`

**En docker-compose:**
```yaml
healthcheck:
  test: ['CMD-SHELL', 'pg_isready -U postgres -h localhost']
  interval: 10s
  retries: 5
```

---

## Observabilidad

### Logs

```bash
# Logs de todos los servicios
docker-compose -f docker-compose.staging.yml logs -f

# Logs solo del API
docker logs -f app-staging-api

# Últimas N líneas
docker logs --tail=50 app-staging-api

# Timestamps
docker logs -t -f app-staging-api
```

### Métricas (opcional)

**Si se necesita monitoring local:**

```bash
# Usar docker stats
docker stats

# Nombre del container | CPU % | Mem | I/O | ...
app-staging-api        2.5%    150MB
app-staging-web        1.2%    120MB
app-staging-postgres   3.1%    256MB
```

### Acceso a PostgreSQL

```bash
# Conectarse con psql
docker exec -it app-staging-postgres psql -U postgres -d app_db

# Listar tablas
postgres=# \dt

# Query de prueba
postgres=# SELECT COUNT(*) FROM pedidos;
```

---

## Troubleshooting

### Puertos ocupados

```bash
# Si ERROR: Bind for 0.0.0.0:3001 failed: port is already allocated

# Encontrar qué está usando el puerto
lsof -i :3001  # macOS/Linux
netstat -ano | findstr :3001  # Windows

# Opción A: Parar el proceso existente
kill -9 <PID>

# Opción B: Cambiar puerto en docker-compose
# ports:
#   - "3002:3001"  # localhost:3002 → container:3001
```

### Database connection refused

```bash
# Si ERROR: failed to connect to database

# 1. Verificar que postgres esté healthy
docker-compose -f docker-compose.staging.yml ps postgres

# 2. Ver logs de postgres
docker logs app-staging-postgres

# 3. Reintentar health check
docker exec app-staging-postgres pg_isready -U postgres

# 4. Reset completo
docker-compose -f docker-compose.staging.yml down -v  # -v = remove volumes
docker-compose -f docker-compose.staging.yml up --build
```

### Migraciones no ejecutadas

```bash
# Si API arranca pero no hay tablas

# 1. Ver logs de migraciones
docker logs app-staging-migrations

# 2. Reintentar manualmente
docker-compose -f docker-compose.staging.yml run migrations npm run migrate

# 3. Verificar que drizzle.config.ts esté correcto
cat modern/packages/db/drizzle.config.ts
```

### Build falla por espacio en disco

```bash
# Si ERROR: no space left on device

# Limpiar imágenes / volúmenes no usados
docker image prune -a  # Remove all dangling images
docker volume prune    # Remove unused volumes
docker system prune    # Limpiar todo

# O remover solo stack staging
docker-compose -f docker-compose.staging.yml down -v
```

---

## IAM Mínimo Esperado (Producción)

**Este documento describe setup local solo. Para producción:**

### Cloud SQL (ej si usa Google Cloud)

```
Rol: cloudsql.client
Perms: cloudsql.instances.connect
       cloudsql.instances.get
```

### Cloud Run (ej si deploya web/api)

```
Rol: run.admin (o run.developer)
Perms: run.services.create
       run.services.update
       run.services.get
       run.services.delete
```

### Secret Manager

```
Rol: secretmanager.secretAccessor
Perms: secretmanager.secrets.versions.access
```

**Nota:** R18 §18 no autoriza ejecutar Terraform apply ni desplegar a produción.

---

## Rollback y limpieza

### Parar stack

```bash
docker-compose -f docker-compose.staging.yml stop
```

### Parar y remover containers

```bash
docker-compose -f docker-compose.staging.yml down
# (Volúmenes PostgreSQL persisten)
```

### Parar, remover + limpiar volúmenes

```bash
docker-compose -f docker-compose.staging.yml down -v
# ADVERTENCIA: elimina datos en PostgreSQL
```

### Remover imágenes built

```bash
docker rmi app-vendedores-staging_api:latest
docker rmi app-vendedores-staging_web:latest
docker rmi app-vendedores-staging_migrations:latest
```

### Reset completo

```bash
# Parar todo
docker-compose -f docker-compose.staging.yml down -v

# Limpiar dangling resources
docker image prune -f
docker network prune -f

# Rebuild desde cero
docker-compose -f docker-compose.staging.yml up --build
```

---

## Checklist Validación R18 §18

- [x] Dockerfile API creado (multi-stage, Node 20-slim)
- [x] Dockerfile Web creado (multi-stage, Next.js standalone)
- [x] Dockerfile.migrations creado (one-shot, drizzle-kit)
- [x] .dockerignore para cada app (node_modules, .env, .git)
- [x] docker-compose.staging.yml creado (PostgreSQL + API + Web + migrations)
- [x] Health checks definido (/-/health en API, /api/health en Web)
- [x] Env vars con placeholders documentados
- [x] Setup guide + troubleshooting completado
- [x] IAM mínimo para producción documentado (sin desplegar)
- [x] Rollback + limpieza instrucciones listos

---

## Next Steps

1. **Local testing:** `docker-compose -f docker-compose.staging.yml up --build`
2. **E2E validation:** curl + navegador manual verificando health endpoints.
3. **Production deployment:** (Deferred post R18, requiere approval separada).

---

**Ubicación de archivos:**
- Dockerfiles: `modern/apps/{api,web}/Dockerfile`, `modern/packages/db/Dockerfile.migrations`
- Compose: `docker-compose.staging.yml` (repo root)
- .dockerignore: `modern/apps/{api,web}/.dockerignore`, `modern/packages/db/.dockerignore`

**Autor:** R18 Frente F automation
**Fecha:** 2026-12-01
