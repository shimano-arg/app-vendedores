# MATRIZ paridad visual — R24 P5.H

Baseline: `main @ 21c488df` (R24 P7). PRs R24 P5.C/D/E (#1643, #1644,
#1642) estaban **OPEN** al momento de armar la matriz. Rutas que
dependen de esos PRs quedan `PENDING_MERGE` hasta que mergeen.

## Convenciones de estado

- **CERTIFIED** — Mariano validó el screenshot moderno contra el
  legacy y declaró paridad aceptable.
- **NEEDS_REVIEW** — captura moderna generada OK; falta comparar con
  legacy (Mariano pendiente).
- **FAIL** — captura moderna falló (error boundary, 500, timeout,
  layout roto).
- **PENDING_MERGE** — la ruta depende de un PR R24 P5.* que todavía
  no mergeó en `main`.
- **PENDING_HUMAN** — la captura moderna existe pero el screenshot
  legacy aún no fue pegado por Mariano en `legacy/<viewport>/`.
- **N/A** — la ruta no aplica en ese viewport (ej. desktop-only).

Las columnas `screenshot moderno` y `screenshot legacy` apuntan al
path relativo dentro de `modern/docs/paridad-visual/`. Si todavía no se
corrió la captura, el campo queda `—`.

## Rutas (21 × 2 viewports = 42 celdas)

### Operativo

| Ruta              | Viewport | Estado            | Screenshot moderno                      | Screenshot legacy                       | Observación                                                       |
|-------------------|----------|-------------------|-----------------------------------------|-----------------------------------------|-------------------------------------------------------------------|
| `/`               | desktop  | NEEDS_REVIEW      | `moderno/desktop/root.png`              | `legacy/desktop/root.png`               | landing; redirect a `/inicio` tras auth.                          |
| `/`               | mobile   | NEEDS_REVIEW      | `moderno/mobile/root.png`               | `legacy/mobile/root.png`                |                                                                   |
| `/inicio`         | desktop  | NEEDS_REVIEW      | `moderno/desktop/inicio.png`            | `legacy/desktop/inicio.png`             | banner usuario + dashboard.                                       |
| `/inicio`         | mobile   | NEEDS_REVIEW      | `moderno/mobile/inicio.png`             | `legacy/mobile/inicio.png`              |                                                                   |
| `/clientes`       | desktop  | PENDING_MERGE     | `moderno/desktop/clientes.png`          | `legacy/desktop/clientes.png`           | PR #1644 aún OPEN — listado legacy-style.                         |
| `/clientes`       | mobile   | PENDING_MERGE     | `moderno/mobile/clientes.png`           | `legacy/mobile/clientes.png`            | PR #1644.                                                         |
| `/productos`      | desktop  | PENDING_MERGE     | `moderno/desktop/productos.png`         | `legacy/desktop/productos.png`          | PR #1644 redesign.                                                |
| `/productos`      | mobile   | PENDING_MERGE     | `moderno/mobile/productos.png`          | `legacy/mobile/productos.png`           | PR #1644.                                                         |
| `/pedidos`        | desktop  | PENDING_MERGE     | `moderno/desktop/pedidos.png`           | `legacy/desktop/pedidos.png`            | PR #1643 transaccionales.                                         |
| `/pedidos`        | mobile   | PENDING_MERGE     | `moderno/mobile/pedidos.png`            | `legacy/mobile/pedidos.png`             | PR #1643.                                                         |
| `/backorder`      | desktop  | PENDING_MERGE     | `moderno/desktop/backorder.png`         | `legacy/desktop/backorder.png`          | PR #1643 transaccionales.                                         |
| `/backorder`      | mobile   | PENDING_MERGE     | `moderno/mobile/backorder.png`          | `legacy/mobile/backorder.png`           | PR #1643.                                                         |
| `/lista-de-espera`| desktop  | PENDING_MERGE     | `moderno/desktop/lista-de-espera.png`   | `legacy/desktop/lista-de-espera.png`    | PR #1643 transaccionales.                                         |
| `/lista-de-espera`| mobile   | PENDING_MERGE     | `moderno/mobile/lista-de-espera.png`    | `legacy/mobile/lista-de-espera.png`     | PR #1643.                                                         |
| `/reparto`        | desktop  | PENDING_MERGE     | `moderno/desktop/reparto.png`           | `legacy/desktop/reparto.png`            | PR #1643 transaccionales.                                         |
| `/reparto`        | mobile   | PENDING_MERGE     | `moderno/mobile/reparto.png`            | `legacy/mobile/reparto.png`             | PR #1643.                                                         |
| `/stock-asignado` | desktop  | PENDING_MERGE     | `moderno/desktop/stock-asignado.png`    | `legacy/desktop/stock-asignado.png`     | PR #1643 transaccionales.                                         |
| `/stock-asignado` | mobile   | PENDING_MERGE     | `moderno/mobile/stock-asignado.png`     | `legacy/mobile/stock-asignado.png`      | PR #1643.                                                         |
| `/seguimiento`    | desktop  | PENDING_MERGE     | `moderno/desktop/seguimiento.png`       | `legacy/desktop/seguimiento.png`        | PR #1644 comerciales.                                             |
| `/seguimiento`    | mobile   | PENDING_MERGE     | `moderno/mobile/seguimiento.png`        | `legacy/mobile/seguimiento.png`         | PR #1644.                                                         |
| `/notifications`  | desktop  | PENDING_MERGE     | `moderno/desktop/notifications.png`     | `legacy/desktop/notifications.png`      | PR #1642 admin+auth+notifications.                                |
| `/notifications`  | mobile   | PENDING_MERGE     | `moderno/mobile/notifications.png`      | `legacy/mobile/notifications.png`       | PR #1642.                                                         |

### Planificación

| Ruta         | Viewport | Estado        | Screenshot moderno                 | Screenshot legacy                  | Observación                             |
|--------------|----------|---------------|------------------------------------|------------------------------------|-----------------------------------------|
| `/planner`   | desktop  | NEEDS_REVIEW  | `moderno/desktop/planner.png`      | `legacy/desktop/planner.png`       | Kanban 6-col.                           |
| `/planner`   | mobile   | NEEDS_REVIEW  | `moderno/mobile/planner.png`       | `legacy/mobile/planner.png`        | drag-drop limitado en touch.            |
| `/buyer`     | desktop  | PENDING_MERGE | `moderno/desktop/buyer.png`        | `legacy/desktop/buyer.png`         | PR #1644 comerciales.                   |
| `/buyer`     | mobile   | PENDING_MERGE | `moderno/mobile/buyer.png`         | `legacy/mobile/buyer.png`          | PR #1644.                               |
| `/forecast`  | desktop  | PENDING_MERGE | `moderno/desktop/forecast.png`     | `legacy/desktop/forecast.png`      | PR #1644.                               |
| `/forecast`  | mobile   | PENDING_MERGE | `moderno/mobile/forecast.png`      | `legacy/mobile/forecast.png`       | PR #1644.                               |
| `/targets`   | desktop  | PENDING_MERGE | `moderno/desktop/targets.png`      | `legacy/desktop/targets.png`       | PR #1644.                               |
| `/targets`   | mobile   | PENDING_MERGE | `moderno/mobile/targets.png`       | `legacy/mobile/targets.png`        | PR #1644.                               |

### Administración

| Ruta        | Viewport | Estado        | Screenshot moderno              | Screenshot legacy               | Observación                                   |
|-------------|----------|---------------|---------------------------------|---------------------------------|-----------------------------------------------|
| `/vendedor` | desktop  | NEEDS_REVIEW  | `moderno/desktop/vendedor.png`  | `legacy/desktop/vendedor.png`   | listado vendedores demo.                      |
| `/vendedor` | mobile   | NEEDS_REVIEW  | `moderno/mobile/vendedor.png`   | `legacy/mobile/vendedor.png`    |                                               |
| `/admin`    | desktop  | PENDING_MERGE | `moderno/desktop/admin.png`     | `legacy/desktop/admin.png`      | PR #1642 admin+auth.                          |
| `/admin`    | mobile   | PENDING_MERGE | `moderno/mobile/admin.png`      | `legacy/mobile/admin.png`       | PR #1642.                                     |
| `/usuarios` | desktop  | NEEDS_REVIEW  | `moderno/desktop/usuarios.png`  | `legacy/desktop/usuarios.png`   | existe desde R24 P1.A-i (#1629).              |
| `/usuarios` | mobile   | NEEDS_REVIEW  | `moderno/mobile/usuarios.png`   | `legacy/mobile/usuarios.png`    |                                               |
| `/permisos` | desktop  | NEEDS_REVIEW  | `moderno/desktop/permisos.png`  | `legacy/desktop/permisos.png`   | R24 P1.A-i.                                   |
| `/permisos` | mobile   | NEEDS_REVIEW  | `moderno/mobile/permisos.png`   | `legacy/mobile/permisos.png`    |                                               |

### Transversales

| Ruta     | Viewport | Estado        | Screenshot moderno            | Screenshot legacy             | Observación                                                       |
|----------|----------|---------------|-------------------------------|-------------------------------|-------------------------------------------------------------------|
| `/mapa`  | desktop  | PENDING_MERGE | `moderno/desktop/mapa.png`    | `legacy/desktop/mapa.png`     | PR #1644 — ruta nueva, no existe en `main`.                       |
| `/mapa`  | mobile   | PENDING_MERGE | `moderno/mobile/mapa.png`     | `legacy/mobile/mapa.png`      | PR #1644.                                                         |
| `/login` | desktop  | NEEDS_REVIEW  | `moderno/desktop/login.png`   | `legacy/desktop/login.png`    | flow PR #1642.                                                    |
| `/login` | mobile   | NEEDS_REVIEW  | `moderno/mobile/login.png`    | `legacy/mobile/login.png`     |                                                                   |

## Resumen

- Total celdas: **42** (21 rutas × 2 viewports).
- `NEEDS_REVIEW`: **16** (rutas ya en `main @ 21c488df`).
- `PENDING_MERGE`: **26** (dependen de #1642 / #1643 / #1644).
- `CERTIFIED`: 0 — ninguna todavía certificada por Mariano.
- `FAIL`: 0 — sin ejecución masiva aún.

## Workflow sugerido

1. Mariano mergea #1642, #1643, #1644 en `main`.
2. Rebase de esta rama (`r24-p5h-qa-paridad-visual`) sobre `main`
   actualizado.
3. Corrida de `pnpm tsx modern/scripts/capture-ui-screenshots.ts`
   contra staging local.
4. Mariano pega capturas legacy en `legacy/<viewport>/<slug>.png`.
5. Mariano actualiza la columna Estado por celda a `CERTIFIED` o
   abre bugs de paridad.
6. Generar baseline del spec con `--update-snapshots` solo cuando
   todos los PR estén merged y Mariano haya aprobado visualmente.
