# Restore staging pipeline — especificacion

**R24 P1.D-i §D — pipeline migraciones + restore en staging cloud**

**Estado:** especificacion no-ejecutable. Documenta el flujo end-to-end; NO ejecutar hasta buy-in operativo.

---

## Objetivo

Levantar una Cloud SQL (PG 16) de staging con:

- Schema completo (migraciones 001-040+ aplicadas).
- Dataset sintetico (NUNCA datos reales).
- Credenciales fuera de git.
- Integration tests reproducibles.

## Restricciones no-negociables

1. **Nunca datos reales.** Ni dumps de prod, ni backups, ni copias anonimizadas parciales.
   El unico origen autorizado es `modern/scripts/staging-seed-synthetic.ts`.
2. **Credenciales en Secret Manager** (o Terraform `sensitive=true`). No en `.env`
   versionado, no en logs, no en commits.
3. **Red privada.** Cloud SQL con private IP; acceso solo desde el subnet de
   staging. Sin public IP.
4. **Firewall:** sin trafico desde IPs residenciales/desarrollo salvo via Cloud SQL
   Auth Proxy con cuenta de servicio dedicada.
5. **Rotacion:** password del usuario `postgres` rotable via Secret Manager
   version bump. El runner lee `POSTGRES_PASSWORD` desde env que inyecta Cloud Run.

## Topologia

```
+---------------------+          +---------------------+
|  CI runner (GH)     |  mTLS    |  Cloud SQL Auth     |
|  o developer laptop +--------->+  Proxy (subnet)     |
|  (cloud-sql-proxy)  |          +----------+----------+
+---------------------+                     |
                                            v
                                 +----------+----------+
                                 |  Cloud SQL PG 16    |
                                 |  (private IP only)  |
                                 +---------------------+
```

- `cloud-sql-proxy` es el unico path de acceso. Requiere IAM
  `roles/cloudsql.client` + cuenta de servicio dedicada.
- GCS bucket `gs://<project>-staging-db-backups` guarda dumps sinteticos
  (retention 7 dias, versioning on).

## Flujo end-to-end

### 1. Local — build dataset sintetico

```bash
# Arrancar PG local embedded.
pnpm --filter @shimano/db run pg:start

# Aplicar migraciones (incluye 040 checksum).
pnpm --filter @shimano/db run migrate

# Poblar sintetico (ver staging-seed-synthetic.ts).
pnpm --filter @shimano/db exec tsx ../../scripts/staging-seed-synthetic.ts
```

**Guard:** el seed VALIDA que no haya emails/nombres/skus que coincidan con
patrones de prod via test unitario (ya existente en `staging-seed-synthetic.ts`).

### 2. Local — dump sintetico

```bash
pg_dump \
  -h localhost \
  -p 5432 \
  -U postgres \
  -d shimano_vendedores \
  --no-owner \
  --no-privileges \
  --no-password \
  --data-only \
  --exclude-table=_migrations \
  --file="backup_synth_$(date -u +%Y%m%dT%H%M%SZ).sql"
```

- `--data-only` + migraciones aplicadas en destino = schema viene por
  migraciones (fuente unica de verdad), datos vienen por dump.
- `--exclude-table=_migrations` evita doble-insert cuando el destino
  ya aplico 001-040 por su lado.

### 3. Upload a GCS staging bucket

```bash
# Autenticar con cuenta de servicio dedicada.
gcloud auth activate-service-account --key-file=/dev/stdin <<<"${GCP_SA_KEY_JSON}"

# Subir.
gsutil cp backup_synth_*.sql gs://<project>-staging-db-backups/
```

**Nota de seguridad:** `GCP_SA_KEY_JSON` viene de Secret Manager (GHA
secret o Cloud Run env), nunca commitea.

### 4. Cloud SQL — aplicar migraciones

```bash
# Via Cloud SQL Auth Proxy en CI runner.
cloud-sql-proxy --port 5432 "<project>:<region>:<instance>" &
sleep 5

POSTGRES_HOST=127.0.0.1 \
POSTGRES_PORT=5432 \
POSTGRES_DB=shimano_vendedores \
POSTGRES_USER=postgres \
POSTGRES_PASSWORD="${POSTGRES_PASSWORD_SM}" \
  pnpm --filter @shimano/db run migrate
```

- `POSTGRES_PASSWORD_SM` sale de Secret Manager.
- Checksum (040) se persiste; cualquier drift futuro en las SQL
  loguea WARNING al proximo run.

### 5. Cloud SQL — restore dataset sintetico

Dos opciones:

**A) via `gcloud sql import` (recomendado en prod ops):**

```bash
gcloud sql import sql <instance> \
  gs://<project>-staging-db-backups/backup_synth_*.sql \
  --database=shimano_vendedores \
  --user=postgres
```

- Pro: managed, no requiere Auth Proxy.
- Con: no transaccional; si falla a mitad, deja estado parcial.

**B) via `psql` sobre Auth Proxy (recomendado en iteracion):**

```bash
psql \
  -h 127.0.0.1 \
  -p 5432 \
  -U postgres \
  -d shimano_vendedores \
  --single-transaction \
  -f backup_synth_*.sql
```

- Pro: `--single-transaction` garantiza all-or-nothing.
- Con: requiere Cloud SQL Auth Proxy activo.

### 6. Integration tests contra staging

```bash
POSTGRES_HOST=127.0.0.1 \
POSTGRES_PORT=5432 \
POSTGRES_DB=shimano_vendedores \
POSTGRES_USER=postgres \
POSTGRES_PASSWORD="${POSTGRES_PASSWORD_SM}" \
REQUIRE_PG=1 \
  pnpm -r test
```

El flag `REQUIRE_PG=1` activa los tests `r17_frente_a_integration.test.ts`
y los F8/R18+ que validan el schema runtime.

## Reset / rotacion

### Reset total (synthetic-only)

```bash
# Drop + recreate database.
gcloud sql databases delete shimano_vendedores --instance=<instance>
gcloud sql databases create shimano_vendedores --instance=<instance>

# Reaplicar migraciones + reseed.
# (ver pasos 4+5 arriba)
```

### Rotacion de password

Flujo de alto nivel (ver runbook interno operativo; no se documentan comandos
concretos de administracion de secretos en este repositorio):

1. Generar un valor nuevo con un generador criptografico (por ejemplo
   `openssl rand -base64 32`).
2. Publicar una nueva version del secreto `postgres-password-staging` en el
   gestor de secretos del entorno.
3. Actualizar la credencial del usuario `postgres` en la instancia Cloud SQL
   staging.
4. Hacer rollout del servicio Cloud Run para que el runtime tome la nueva
   version inyectada.

## CI integration (futuro)

Workflow sugerido en `.github/workflows/staging-sync.yml` (NO crear aun):

```yaml
on:
  workflow_dispatch:
  schedule:
    - cron: '0 6 * * 1'  # lunes 06:00 UTC

jobs:
  sync:
    runs-on: ubuntu-latest
    permissions:
      id-token: write  # OIDC a GCP
    steps:
      - uses: actions/checkout@v4
      - uses: google-github-actions/auth@v2
        with:
          workload_identity_provider: ${{ secrets.WIF_PROVIDER }}
          service_account: ${{ secrets.SA_STAGING_SYNC }}
      - uses: google-github-actions/setup-gcloud@v2
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @shimano/db run pg:start
      - run: pnpm --filter @shimano/db run migrate
      - run: pnpm --filter @shimano/db exec tsx ../../scripts/staging-seed-synthetic.ts
      - run: |
          pg_dump -h localhost -U postgres -d shimano_vendedores \
            --no-owner --no-privileges --data-only \
            --exclude-table=_migrations \
            > dump.sql
      - run: gsutil cp dump.sql gs://${{ secrets.STAGING_BUCKET }}/
      - run: gcloud sql import sql ${{ secrets.STAGING_INSTANCE }} gs://${{ secrets.STAGING_BUCKET }}/dump.sql --database=shimano_vendedores
```

**Guardas del workflow:**

- OIDC (sin service account key en GHA).
- Cuenta de servicio dedicada con scope minimo (`cloudsql.client` + `storage.objectAdmin` en el bucket).
- Trigger manual + semanal (sin push-to-main triggers).

## Observabilidad

- Logs de `migrate.ts` en Cloud Logging → sink a BQ via log router (1 tabla por app).
- Alerta en Cloud Monitoring si `[migrate] WARNING: CHECKSUM MISMATCH` aparece en
  staging: notifica a Mariano (R24 §A behavior).
- Dashboards: nro de migraciones aplicadas, latencia del migrate run, errors.

## Rollback

Un restore roto se recupera destruyendo la DB y re-ejecutando el pipeline
(todo el dataset es sintetico y reproducible). No hay backups a preservar.

Si una migracion rompe staging:

1. `gcloud sql instances patch <instance> --backup-start-time=HH:MM` genera
   snapshot pre-migracion.
2. `gcloud sql backups restore <backup-id> --restore-instance=<instance>` revierte.
3. Fix en rama, re-run del pipeline.

## Aprobaciones pendientes

- [ ] Buy-in de ops para crear bucket GCS + Cloud SQL instance staging.
- [ ] Workload Identity Federation (OIDC) configurado en GCP con SA
      dedicado `sa-staging-sync@<project>.iam.gserviceaccount.com`.
- [ ] Secret Manager secrets creados: `postgres-password-staging`.
- [ ] Alerta Cloud Monitoring para checksum mismatch WARNING.
- [ ] Runbook de incidentes (cuando falla un import).

Hasta que esas aprobaciones esten, este documento vive solo como
especificacion de disenio. No ejecutar `gsutil`, `gcloud sql`,
`cloud-sql-proxy` contra ningun proyecto productivo.
