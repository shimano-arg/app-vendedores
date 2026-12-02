# frontend-new — archivado 20261202

Este directorio es un componente deprecado del repo. Se movió a `archive/`
para preservar histórico sin dejarlo accesible como código activo.

## Motivo (R20 Frente F)

- Sin CI activo (ver `.github/workflows/`).
- Sin consumidores vivos tras verificación `scripts/retire-obsolete-components.sh`.
- Acumuló alertas Dependabot que no justifican mantenerlo vivo.

## Re-habilitación (si alguna vez hace falta)

1. `git mv archive/frontend-new-20261202 frontend-new`
2. Revisar lockfiles vs el patch Dependabot vigente al momento del retiro.
3. Volver a conectar a un workflow explícito.

## Alcance

Mover **no** borra. Toda la historia Git (`git log --follow`) se preserva.
