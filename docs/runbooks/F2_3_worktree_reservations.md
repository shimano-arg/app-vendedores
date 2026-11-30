# F2.3 — Worktree reservations runbook

## Que es

Mecanismo cooperativo de lock para coordinar multiples agentes escribiendo
sobre los ~90 worktrees activos del repo. El objetivo es exclusion mutua por
`(worktree_path, branch)`, con TTL y recuperacion automatica si un agente
muere sin liberar.

El registro RUNTIME (locks activos) vive en:

    <RESPUESTAS>/MODERNIZACION_MASTER/registry/active_reservations.json

El INVENTARIO estatico de worktrees (SHA, estado PR, categoria) sigue en:

    <RESPUESTAS>/MODERNIZACION_MASTER/registry/worktrees_registry.json

Ambos archivos viven FUERA del repo (en el folder privado de respuestas) para
que no se versionen junto con el codigo.

## Como usar — flujo tipico de un agente

1. **Antes de escribir** en `<worktree>`:

       python scripts/governance/wt_lock.py reserve \
         --worktree "<ruta absoluta>" \
         --branch "<nombre de branch>" \
         --agent "<nombre del agente u orquestador>" \
         --base-sha "<sha corto que vas a usar como base>" \
         --scope "archivo1,archivo2" \
         --ttl 7200

   Si el comando devuelve codigo 0, tomaste la reserva. El `reservation_id` del
   JSON de salida es tu handle. Si devuelve codigo 2 (CONFLICT), otro agente
   ya tiene el lock; esperar o abortar segun el caso.

2. **Mientras trabajas**, si el trabajo puede exceder el TTL:

       python scripts/governance/wt_lock.py renew --id <uuid> --ttl 7200

3. **Al terminar** (SIEMPRE):

       python scripts/governance/wt_lock.py release --id <uuid>

4. **Cada tanto** (orquestador o cron del operador):

       python scripts/governance/wt_lock.py cleanup --check-pid

   Para liberar locks huerfanos de agentes que murieron sin release.

## Codigos de salida

| Codigo | Significado |
|--------|-------------|
| 0 | OK |
| 1 | Error interno (IO corrupto, etc.) |
| 2 | CONFLICT (otro agente tiene el lock, o se intento renew de uno vencido) |
| 3 | NOT_FOUND (reservation_id no existe) |
| 4 | SCHEMA_MISMATCH (store escrito por version nueva, refusing to operate) |

## Schema

```jsonc
{
  "schema_version": 1,
  "generated_at_ts": 1796000000,
  "reservations": [
    {
      "reservation_id": "<uuid4>",
      "worktree_path": "C:/.../APP VENDEDORES",
      "branch": "feat/foo",
      "base_sha": "5c364353",
      "agent_name": "orquestador-f2-3",
      "agent_id": "<uuid4>",
      "pid": 88044,
      "host": "SAU-069",
      "scope_files": ["index.html"],
      "created_at_ts": 1796000000,
      "reserved_until_ts": 1796007200,
      "last_heartbeat_ts": 1796000000,
      "ttl_seconds": 7200,
      "notes": null
    }
  ]
}
```

## Garantias

* **Atomicidad**: cada operacion usa `filelock.FileLock` sobre
  `active_reservations.json.lock`. Dos procesos no pueden observar el store
  en estado intermedio.
* **Exclusion mutua** por `(worktree_path, branch)`. Normalizacion de paths
  insensitiva a mayusculas en Windows.
* **Identidad** de propietario: UUID + pid + host + agent_name.
* **Caducidad**: toda reserva tiene `reserved_until_ts`. `reserve()` descarta
  automaticamente entradas vencidas antes de insertar la nueva.
* **Heartbeat**: `renew()` actualiza `last_heartbeat_ts` y `reserved_until_ts`.
* **Recuperacion**: `cleanup_expired()` pasa periodicamente; con
  `check_pid_liveness` tambien detecta procesos del mismo host que murieron.
* **Versionado**: `schema_version` persistido; version nueva mas alta refusa
  escribir (erro 4).

## Compatibilidad con git worktree lock

El git tiene su propio `git worktree lock`. Nuestro mecanismo es puramente
cooperativo: no obliga a git, no modifica el working tree, no bloquea
operaciones de git. Un worktree puede tener `locked` en git (whitelist de
Mariano) y a la vez estar reservado aqui por un agente. Ambos conceptos son
independientes y acumulables.

## Integracion con el inventario

* `worktrees_registry.json` queda como fuente de verdad del inventario
  (categoria, PR, owner_hint, estado git). Se refresca con el helper de
  F2.3-fase-1 (clasificador).
* `active_reservations.json` es solo runtime. Es seguro borrarlo si queda
  huerfano; la unica consecuencia es perder el estado de locks actuales.

## Pruebas

Las pruebas viven en `tests/python/test_worktree_reservations.py`. Cubren:

* T1 reserva exclusiva.
* T2 conflicto por path+branch, T2b branch distinta OK, T2c normalizacion.
* T3 release libera, T3b release de uuid inexistente da 3.
* T4 expiracion por TTL.
* T5 concurrencia real con 10 threads: exactamente 1 gana.
* T6 cleanup no toca locks vigentes.
* renew extiende TTL, renew expirado es CONFLICT.
* find retorna solo live.
* schema_version mismatch refuses.
* persistencia roundtrip.

Ejecutar:

    python tests/python/test_worktree_reservations.py

**Tests de integracion con el orquestador** (R8 §12, ver mas abajo):
`tests/python/test_worktree_orchestrator_integration.py`. Cubren CLI
parse-worktree-cmd, check-path, check-command, y mutual exclusion REAL
inter-proceso (via `multiprocessing.Pool` + via binario CLI
concurrente).

    python tests/python/test_worktree_orchestrator_integration.py

## Integracion con el orquestador Claude Code (R8 §12)

El API y el CLI stand-alone (ver arriba) son los primitives. Para que los
subagentes de Claude Code honren las reservas automaticamente al crear
nuevos worktrees, los **hooks PreToolUse** (ver PR #1503,
`.claude/hooks/pre-tool-use-gate.ps1`) pueden consultar el store ANTES de
ejecutar un `git worktree add`.

### Flujo integrado

1. Subagente planea ejecutar `git worktree add <path> <branch>`.
2. El hook PreToolUse de Claude Code recibe el `tool_input.command`.
3. El hook llama al **bridge PowerShell** (ver "Bridge" abajo), que
   delega al CLI Python `wt_lock.py check-command`.
4. Si el path esta reservado por OTRO agente (no coincide `agent_id`):
   bridge devuelve exit 2; el hook emite `permissionDecision=deny` con
   motivo R-05 (branch/path reservado).
5. Si el path esta libre (o el dueño es el propio agente): bridge devuelve
   exit 0; el hook permite ejecucion.
6. Al terminar el subagente, debe invocar `wt_lock.py release --id <uuid>`
   explicitamente. La politica de "cleanup implicito al exit" queda para
   `cleanup --check-pid` corrido por el orquestador cada N minutos.

### Bridge PowerShell

Archivo: `scripts/governance/check-worktree-reservation.ps1`.

Es un wrapper delgado que:

* Recibe `-Command <string>` y opcional `-AgentId <uuid>` + `-StorePath`.
* Invoca `python scripts/governance/wt_lock.py check-command --command <cmd>`.
* Propaga el exit code (0=allow, 2=deny) y el JSON de salida.
* Si el CLI no existe o python no se encuentra, devuelve exit 10 y el
  hook principal debe tratarlo como "fail-open" (no bloquear por bugs
  propios), consistente con la politica de PR #1503.

### Comandos CLI para el hook

Dos subcomandos nuevos del `wt_lock.py` (2026-11-30):

    # Parsea un string shell. Devuelve JSON {path, branch, detached}
    # si matchea `git worktree add`. Exit 0 ok, 10 no-match.
    python scripts/governance/wt_lock.py parse-worktree-cmd \
      --command "git worktree add ../foo feat/bar"

    # One-shot: parse + check-path. Exit 0 safe, 2 conflict.
    python scripts/governance/wt_lock.py check-command \
      --command "git worktree add ../foo feat/bar" \
      --agent-id <optional-own-agent-uuid>

    # Check puro por path. Exit 0 libre, 2 conflicto.
    python scripts/governance/wt_lock.py check-path \
      --path "C:/.../wt1" \
      --branch "feat/bar" \
      --agent-id <optional>

### Propiedades garantizadas por el patron integrado

* **Mutual exclusion real inter-proceso**: validada por
  `MultiProcessMutualExclusionTests` en los tests. Con 10 workers via
  `multiprocessing.Pool` (spawn context, Windows-compatible) competiendo
  por el mismo `(path, branch)`, **exactamente 1 gana**. Los otros 9
  obtienen `ReservationConflict`. Repite tambien via subprocess de CLI
  (no API Python directa) para cubrir la ruta real de los hooks.
* **Own-agent allowance**: si el agente propio ya tiene la reservation,
  el check no es conflicto. Soporta el caso de un agente que hace el
  `reserve` y despues ejecuta `git worktree add` dentro de la misma
  sesion.
* **Fail-open ante bugs**: si el bridge PS falla (python missing, CLI
  roto), devuelve exit 10 que el hook trata como no-decidir -> permite.
  Preferimos UN worktree duplicado accidental antes que bloquear todas
  las operaciones si el store se rompe.
* **Compatibilidad con PR #1503**: el R-05 original de
  `pre-tool-use-gate.ps1` lee un formato legacy (`scripts/governance/
  reservations.json`). El bridge nuevo usa el store oficial de F2.3
  (`<RESPUESTAS>/MODERNIZACION_MASTER/registry/active_reservations.json`).
  Cuando PR #1503 mergee, se puede adaptar su R-05 para llamar al
  bridge en vez de parsear JSON legacy.

### Ejemplo de invocacion desde el hook

```powershell
if ($toolName -eq 'Bash' -or $toolName -eq 'PowerShell') {
  if ($command -match '(?i)\bgit\s+worktree\s+add\b') {
    # Bridge vive en scripts/governance/ porque .claude/ esta gitignored.
    $bridgePath = Join-Path $repoRoot 'scripts\governance\check-worktree-reservation.ps1'
    $ownId = $env:CLAUDE_AGENT_ID
    & $bridgePath -Command $command -AgentId $ownId
    $rc = $LASTEXITCODE
    if ($rc -eq 2) {
      Write-DenyDecision -RuleId 'R-05' -Reason "worktree ocupado por otro agente"
      exit 0
    }
    # rc=10 -> fail-open: bug interno del bridge no debe bloquear.
  }
}
```

## Limitaciones conocidas

* **Multi-host**: el `pid` check solo cubre el host local. Un agente en otra
  maquina que muere sin release solo sera recuperado por `cleanup_expired`
  al vencer el TTL. No hay deteccion cross-host.
* **No es security**: es cooperativo. Un agente malicioso puede ignorar la
  reserva. Se asume buena fe entre agentes.
* **No granula por archivo**: el lock es worktree-wide por diseno. Los
  `scope_files` son solo un hint humano.
* **Store compartido**: si varios hosts escriben al mismo store (ej.
  mountado por red), la atomicidad depende del lock del sistema de archivos
  remoto. Testear antes de depender de eso.

## Dependencias

* Python 3.10+ (se usa `str | None` en annotations).
* `filelock >= 3.0` (cross-platform file locking).

## Historial

| Fecha | Version | Cambio |
|-------|---------|--------|
| 2026-11-30 | v1 | Primera implementacion (F2.3 resolucion Mariano). |
| 2026-11-30 | v1.1 | Integracion con orquestador: subcomandos CLI `parse-worktree-cmd`, `check-path`, `check-command`. Bridge PowerShell `scripts/governance/check-worktree-reservation.ps1`. Tests multi-proceso (R8 §12). |
