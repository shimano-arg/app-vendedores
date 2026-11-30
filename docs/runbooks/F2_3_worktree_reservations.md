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

    python -m pytest tests/python/test_worktree_reservations.py -v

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
