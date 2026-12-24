# CHANGELOG — F2.3 worktree reservations (2026-11-30)

**Version**: F2.3-impl-v1
**Archivos tocados**:
- `scripts/governance/__init__.py` (nuevo)
- `scripts/governance/worktree_reservations.py` (nuevo)
- `scripts/governance/wt_lock.py` (nuevo, CLI)
- `tests/python/test_worktree_reservations.py` (nuevo, 15 tests)
- `docs/runbooks/F2_3_worktree_reservations.md` (nuevo)
- `docs/CHANGELOG-f2-3-worktree-reservations-2026-11-30.md` (este archivo)

**Motivacion**: resolucion Mariano 2026-11-30 (seccion 13 del documento
`RESOLUCION_CONSOLIDADA_v1_2026-11-30.md`). F2.3 previo (2026-11-29) solo
habia clasificado 88 worktrees + propuesto una politica informal de
reserva via campos `reserved_by / reserved_at_ts / reserved_until_ts` sobre
el mismo JSON de inventario. Faltaba el mecanismo ACTIVO: exclusion mutua,
atomicidad, identidad del agente, caducidad y recuperacion.

## Antes

El unico artefacto existente era `worktrees_registry.json` (snapshot
estatico de 88 worktrees con campos `reserved_by`, `reserved_at_ts`,
`reserved_until_ts` siempre en `null`). Mas de un agente reescribiendo el
mismo JSON tenia riesgo real de:

1. **Race conditions** (dos agentes leen el JSON, ambos encuentran lock
   libre, ambos escriben la reserva, el ultimo gana silenciosamente).
2. **Locks huerfanos** indefinidos (si el agente muere antes de hacer
   release, nadie limpia).
3. **Falta de identidad** (solo campos `reserved_by` sin pid, host, agent_id
   para distinguir reintentos del mismo agente de un conflicto real).
4. **Cross-contaminacion con inventario**: mezclar RUNTIME state (locks) con
   INVENTORY state (categoria, PR) hace que cada refresh del inventario
   pueda pisar locks activos.

## Problema

Con ~91 worktrees activos (88 clasificados + 3 nuevos post-F2.3:
`f1-3-barreras-20261130`, `f6-adrs-20261130`, `tmp-hosting-staging`) y
varios agentes trabajando en paralelo, la falta de un mecanismo de lock
efectivo deriva en:

- Agentes pisando commits entre si sobre la misma branch.
- Trabajo perdido por rebase forzado.
- Debug extra para identificar que agente dejo el repo en estado
  intermedio.

Resolucion de Mariano: hay que tener lock cooperativo FUNCIONAL antes de
desatar subagentes en paralelo sobre el pool de worktrees.

## Cambio

Se introduce `scripts/governance/worktree_reservations.py` con la clase
`WorktreeReservationStore` y la API:

- `reserve(worktree_path, branch, agent_name, base_sha, scope_files, ttl_seconds)` → `Reservation` o `ReservationConflict`.
- `release(reservation_id)` → OK o `ReservationNotFound`.
- `renew(reservation_id, ttl_seconds)` → `Reservation` o `ReservationConflict` si ya expiro.
- `list_active(include_expired=False)` → `list[Reservation]`.
- `cleanup_expired(check_pid_liveness=False)` → lista harvested.
- `find(worktree_path, branch)` → `Reservation | None`.

Persistencia en JSON nuevo `active_reservations.json` (separado del
inventario). Cada operacion toma `filelock.FileLock` sobre el sibling
`.lock`, garantizando atomicidad del ciclo read-modify-write.

Cada reservation guarda: `reservation_id` (UUID4), `worktree_path`, `branch`,
`base_sha`, `agent_name`, `agent_id` (UUID4), `pid`, `host`, `scope_files`,
`created_at_ts`, `reserved_until_ts`, `last_heartbeat_ts`, `ttl_seconds`,
`notes`. Todo el store carga un `schema_version` que, si viene mas alto que
el codigo, hace que el loader se niegue a escribir (error 4).

CLI en `scripts/governance/wt_lock.py` expone `reserve | release | renew |
status | cleanup` con codigos de salida 0 (OK) / 2 (CONFLICT) / 3 (NOT_FOUND)
/ 4 (SCHEMA_MISMATCH) / 1 (otros).

## Por que

- **`filelock` vs lock casero**: libreria ya validada en el ecosistema
  Python, cross-platform (fcntl en POSIX, msvcrt.locking en Windows). Evita
  reinventar edge cases (lock no liberado, timeout, reentrancia). Ya estaba
  instalada (4.2.0).
- **JSON unico archivo + FileLock sibling**: mas simple que SQLite o un
  daemon. Bastante bueno para decenas-de-locks, cientos-de-operaciones/dia.
- **Normalizacion de paths case-insensitive en Windows**: `C:/x` y `c:\\x`
  colapsan al mismo key para evitar que dos agentes crean que estan en
  worktrees distintos.
- **TTL + heartbeat**: patron estandar. Si un agente muere, nadie le
  renovara, y `cleanup_expired` libera. Si el trabajo es largo, el agente
  llama `renew` para extender.
- **PID liveness opcional (`check_pid_liveness=True`)**: layer defensivo
  adicional para el mismo host. No se activa por default porque no cubre
  cross-host y podria crear falsos positivos.
- **Separar runtime vs inventario**: el inventario se puede refrescar sin
  tocar los locks. Los locks se pueden limpiar sin tocar el inventario.
- **Alternativa descartada**: Firestore como lock store. Requiere credencial
  GCP, latencia red, cuentas por costo. Overkill para coordinacion local.
- **Alternativa descartada**: `git worktree lock`. Es el mecanismo nativo,
  pero (a) no tiene concepto de agente / TTL, (b) no se puede consultar
  programaticamente de forma simple, (c) bloquea operaciones de git que
  tambien usa Mariano fuera del contexto multi-agente. Los dos conceptos
  son compatibles y acumulables.

## Verificacion

- **Tests**: `python -m pytest tests/python/test_worktree_reservations.py -v`
  → **15 passed in 0.94s** (local 2026-11-30).
  - T1 exclusive reserve by path+branch.
  - T2 segundo reserve mismo (path, branch) → CONFLICT.
  - T2b branch distinta misma path → OK.
  - T2c normalizacion de paths Windows.
  - T3 release libera.
  - T3b release uuid inexistente → NOT_FOUND.
  - T4 expiracion por TTL libera automaticamente.
  - **T5 concurrencia real**: 10 threads compiten por el mismo lock,
    exactamente 1 gana. Pass en 0.3s.
  - T6 cleanup_expired no toca locks aun vigentes.
  - renew extiende TTL + bumpea heartbeat.
  - renew expirado → CONFLICT + eviction del store.
  - find retorna solo live.
  - schema version mismatch → SchemaMismatch (exit 4).
  - persistencia roundtrip via nuevo store sobre mismo archivo.

- **CLI smoke**: ejecutado localmente con `tempfile.TemporaryDirectory`:
  - `reserve` → exit 0 + reservation_id.
  - `reserve` duplicado → exit 2 (CONFLICT).
  - `status` → muestra 1 reserva activa.
  - `renew` → exit 0, extiende TTL.
  - `release` → exit 0.
  - `release` repetido → exit 3 (NOT_FOUND).
  - `cleanup` → exit 0, 0 harvested.

- **No regresion**: scripts nuevos, no modifican codigo existente. No tocan
  worktrees locked ni el inventario `worktrees_registry.json`.

## Rollback

Safe revertir. Los scripts son gobernanza aislada; borrar los 3 archivos
Python + el runbook no afecta codigo de app, functions, rules ni ningun
flow productivo. El unico efecto de rollback es que los agentes vuelven al
estado 2026-11-29: sin lock cooperativo efectivo.

`active_reservations.json` vive fuera del repo y se puede borrar a mano
cuando quieras forzar reset de todos los locks (equivalente a soltar todas
las reservas).

## Limitaciones (ver tambien runbook)

- Multi-host: pid check solo cubre local. Agente muerto en otra maquina
  depende del TTL para liberarse.
- Lock granular por archivo: no implementado. Hoy lock es worktree-wide.
  `scope_files` queda como hint humano.
- Store compartido por red: atomicidad depende del FS remoto.
- Agente malicioso: mecanismo es cooperativo, no de seguridad.

---

## Follow-up: integracion con orquestador Claude Code (R8 §12, 2026-11-30)

**Archivos nuevos**:
- `scripts/governance/check-worktree-reservation.ps1` (bridge PowerShell;
  vive en governance porque `.claude/` esta gitignored en el repo hasta
  que PR #1505 habilite el versionado de `.claude/hooks/`).
- `tests/python/test_worktree_orchestrator_integration.py` (26 tests
  stdlib unittest + multiprocessing).

**Archivos modificados**:
- `scripts/governance/wt_lock.py`: 3 subcomandos nuevos
  (`parse-worktree-cmd`, `check-path`, `check-command`) +
  `_parse_worktree_add` helper.
- `docs/runbooks/F2_3_worktree_reservations.md`: seccion "Integracion con
  el orquestador Claude Code".

**Motivacion** (Mariano R7 §4, R8 §12):
El API y CLI de F2.3 eran stand-alone. Para completar el requisito
"integracion efectiva con el orquestador", hace falta un camino para
que los hooks PreToolUse de Claude Code (PR #1503) honren las reservas
automaticamente al detectar `git worktree add`.

**Diseno**:
- **Opcion elegida: alternativa minimal**. Agregamos primitives CLI
  (`parse-worktree-cmd` + `check-command`) y un bridge PowerShell que
  los invoca. No modificamos `pre-tool-use-gate.ps1` (vive en PR #1503,
  no interferimos con ese worktree). El consumer en #1503 lo adapta
  cuando mergee.
- **Tests multi-proceso reales**: ampliamos la cobertura mas alla del
  T5 de threading (intra-proceso). Ahora
  `MultiProcessMutualExclusionTests` lanza 10 workers via
  `multiprocessing.Pool` (contexto spawn, Windows-compatible), todos
  compitiendo por la misma reservation sincronizada via sentinel file.
  Solo 1 gana; el resto obtiene `CONFLICT`. Repite tambien a traves
  del BINARIO `wt_lock.py` para validar la ruta que usan los hooks.
- **Own-agent allowance**: `check-path --agent-id <own>` no bloquea si
  la reservation existente pertenece al mismo `agent_id`. Permite el
  flujo "agente reserva, agente ejecuta git worktree add" sin
  self-conflict.

**Nuevos exit codes del CLI**:
- `parse-worktree-cmd`: exit 10 = no es `git worktree add` (NO_MATCH).
- `check-path`: exit 2 = conflicto.
- `check-command`: exit 0 safe, exit 2 conflict.

**Verificacion local**:
- 26 tests nuevos PASS en ~7s: 11 parse, 7 check-path, 4 check-command,
  3 multi-proceso, 1 end-to-end flow.
- 15 tests originales (`test_worktree_reservations.py`): sin regresion.
- Bridge PowerShell probado manualmente con reserva real + conflicto
  detectado + exit 2 propagado correctamente.

**Lo que NO hacemos** (fuera de scope F2.3 followup):
- Modificar `pre-tool-use-gate.ps1` de PR #1503. Esa PR aun esta DRAFT
  en otra rama y adaptara su R-05 para llamar al bridge cuando mergee.
- Agregar hook SessionEnd/PostToolUse que libere automaticamente. El
  orquestador debe llamar `release` explicito o `cleanup --check-pid`
  periodicamente.
- Reemplazar git worktree lock nativo. El mecanismo es cooperativo,
  acumulable con `git worktree lock`.

**Rollback**:
Revertir los 4 archivos (2 nuevos + 1 modificado + 1 doc). El API de
reservas queda intacto; los hooks siguen sin consultar el store.
