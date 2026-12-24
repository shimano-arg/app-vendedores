# frontend-new — archivado 20261202

Este directorio es un componente deprecado del repo. Se movió a `archive/`
para preservar histórico sin dejarlo accesible como código activo.

## Motivo (R20 Frente F)

- Sin CI activo (ver `.github/workflows/`).
- Sin consumidores vivos tras verificación `scripts/retire-obsolete-components.sh`.
- Acumuló alertas Dependabot que no justifican mantenerlo vivo.

## Re-habilitación (si alguna vez hace falta)

1. `git mv archive/frontend-new-20261202 frontend-new`
2. Restaurar `package.json` desde `git log --follow archive/frontend-new-20261202/package.json` (R23 removió el manifest activo).
3. Revisar lockfiles vs el patch Dependabot vigente al momento del retiro.
4. Volver a conectar a un workflow explícito.

## Alcance

Mover **no** borra. Toda la historia Git (`git log --follow`) se preserva.

## R23 Frente D — manifest removal (2026-12-02)

R23 §10 removió `package.json` para evitar que Dependabot sigue abriendo alertas sobre dependencias de un componente sin CI y sin consumidores. El resto del árbol (fuentes, tests, configs) se mantiene para audit. Historial Git íntegro vía `git log --follow -- archive/frontend-new-20261202/package.json`. Alertas pre-R23 dismissed con reason `not_used` (CRITICAL vitest, HIGH zod/vite, MEDIUM vite/vitest, LOW vite).
