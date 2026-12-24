# CI Deploy Pipeline: Functions + Rules

**Workflow**: `.github/workflows/deploy-functions-rules.yml`

## Qué hace

| Disparo | Resultado |
|---------|-----------|
| Push a `main` que toca `functions/**`, rules o el workflow | Solo valida: lint, carga de los módulos de functions, config y rules. **No despliega.** |
| Manual con `dry_run=true` (default) | Igual que arriba. |
| Manual sobre `main` con `dry_run=false` | Valida y despliega lo indicado en `only`. |

**Mergear a `main` no despliega functions ni rules.** Si un cambio toca la web
y una function, desplegar la function antes de mergear, o la web publicada
puede llamar a una versión vieja.

## Inputs

| Input | Default | Notas |
|-------|---------|-------|
| `environment` | `production` | Alias `default` / `staging` de `.firebaserc`. |
| `only` | `functions,firestore:rules,storage` | Preferir lo mínimo, ej. `functions:nombreCF`. |
| `dry_run` | `true` | `false` habilita el despliegue real. |

## Requisitos

- Secret `FIREBASE_TOKEN` en el repositorio. Sin él, el despliegue se corta antes
  de tocar nada.
- `functions/.env.example` es la fuente del env de las functions en CI. Si se
  agrega una variable nueva (no secreta), sumarla ahí: lo que falte no llega a
  producción. Los secretos van en Secret Manager, nunca en ese archivo.

## Rollback

Revertir el commit en `main` y volver a correr el workflow con `dry_run=false`
sobre lo mismo que se había desplegado.
