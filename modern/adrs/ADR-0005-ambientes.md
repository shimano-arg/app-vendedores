# ADR-0005: Matriz de ambientes dev / test / staging / prod

- **Estado**: Aceptada (propuesta; aprobacion de infra pendiente)
- **Fecha**: 2026-11-30
- **Decisores**: owner, pendiente validacion CTO
- **Relacionado**: ADR-0003 (Postgres), Resolucion Consolidada N 3 Section 4.1

## Contexto

La app actual tiene un unico entorno "prod" con cambios desplegandose
directamente desde `main`. Los incidentes historicos
(`feedback_firebase_deploy_extensions_force.md`, v1565 rollout, etc.)
demuestran que faltan gates.

## Matriz

| Ambiente | GCP project | Cloud SQL tier | Cloud Run min/max | DNS | Firestore legacy | Auth | Gate |
|----------|-------------|-----------------|---------------------|-----|------------------|------|------|
| **dev** | `shimano-crm-dev` | db-f1-micro ZONAL | 0 / 3 | `dev.vendedores.shimano.ar` | read only sandbox | sin | PR open |
| **test** | `shimano-crm-test` | db-f1-micro ZONAL | 0 / 3 | `test.vendedores.shimano.ar` | mock | sin | PR passing |
| **staging** | `shimano-crm-staging` | db-custom-2-7680 ZONAL | 1 / 10 | `staging.vendedores.shimano.ar` | read only replica | Google SSO equipo | merge a `main` |
| **prod** | `shimano-crm-prod` | db-custom-4-15360 REGIONAL HA | 2 / 50 | `vendedores.shimano.ar` | dual-write luego off | Google SSO equipo + IAP | aprobacion owner |

## Variables por ambiente

| Variable | dev | test | staging | prod |
|----------|-----|------|---------|------|
| `APP_ENV` | `dev` | `test` | `staging` | `prod` |
| `LOG_LEVEL` | `debug` | `info` | `info` | `warn` |
| `NEXT_PUBLIC_API_BASE_URL` | Cloud Run URL dev | ... test | ... staging | ... prod |
| `POSTGRES_HOST` | Cloud SQL dev priv IP | test | staging | prod primary |
| `SENTRY_DSN` | dev DSN | test DSN | staging DSN | prod DSN |
| `FIRESTORE_PROJECT_ID` | sandbox | mock | prod (read-only) | prod (dual-write) |

## Promocion entre ambientes

```
PR open ---> dev (auto deploy)
            |
            v
PR merged -> test (auto deploy + smoke tests)
            |
            v (nightly)
         staging (auto deploy + e2e tests + manual QA)
            |
            v (aprobacion owner)
          prod (deploy canary 5%, auto-promote si SLO ok)
```

## Secrets

- Google Secret Manager por proyecto GCP.
- Naming: `${env}/${app}/${key}` ej. `prod/api/database-url`.
- Rotacion anual minima; rotacion inmediata si leak.
- Ningun secret en `.env.local` compartido.

## Observaciones

- `dev` y `test` comparten tier barato para costear ~USD 25/mes combinado.
- `prod` HA agrega ~USD 110/mes vs ZONAL pero elimina RTO en zone failure
  (requisito para app operativa que hace pedidos facturables).

## Consecuencias

### Positivas
- Roll-back claro por ambiente.
- Costos acotados en dev/test.
- Gates de promocion reducen incidentes prod.

### Negativas
- 4 proyectos GCP implica setup inicial ~1 semana.
- Secret Manager rota tokens; CI necesita service account por env.

## Mitigaciones

- Terraform module reusable: 1 workspace por env, mismo HCL.
- Ver `infra/terraform/*.tfvars.example` para templates.
