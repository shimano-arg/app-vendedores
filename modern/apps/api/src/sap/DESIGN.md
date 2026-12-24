# SAP Outbox — Design

Documento conceptual del flow entre el worker SAP outbox, el repository
y el adapter. No contiene credenciales, identificadores de infraestructura
ni endpoints internos; todo lo operativo vive fuera del repo.

## Patron base

Transactional Outbox:

1. La API, dentro de la misma transacción PG que muta el agregado
   (`pedidos`, `nota_credito`, ...), inserta una fila en `sap_outbox`
   con `state='pending'`. Idempotencia a nivel INSERT garantizada por
   `UNIQUE (aggregate_type, aggregate_id, event_type)`.
2. Un worker drena la outbox: reclama un batch, llama al adapter SAP,
   graba el resultado (`acknowledged`, `failed`, `ambiguous`).
3. El worker es seguro para correr en paralelo gracias a
   `FOR UPDATE SKIP LOCKED` sobre el inner SELECT del claim.

El escritor productivo (`functions/core/auto-send-sap-core.js`) se
preserva intacto. El adapter moderno se activa solo cuando
`SAP_ADAPTER_ENABLED=true`; por default está `false`.

## Fencing fuerte con `claim_token` (R24 P1.B)

### Problema abierto

`FOR UPDATE SKIP LOCKED` evita que dos workers reclamen el mismo row
en el mismo instante, pero no cubre:

- **Worker zombie.** Worker A reclama un batch, el UPDATE pasa, luego
  el proceso se cuelga (GC pause, timeout de red, crash blando). Al
  liberarse el lock, worker B detecta un `sent` con `updated_at`
  antiguo via el sweep de inflight recovery y lo re-reclama. Si A
  resucita más tarde y hace `markAcknowledged(id, docNum, response)`,
  pisa el estado de B.
- **Respuesta tardía.** El adapter de A terminó pero el ack local
  llega después del cleanup: no hay forma de distinguir "soy el
  dueño actual" vs "era el dueño cuando empecé".

### Solución

Tres columnas aditivas en `sap_outbox` (migration 039):

| Columna            | Tipo         | Rol                                         |
|--------------------|--------------|---------------------------------------------|
| `claim_token`      | `UUID`       | Identificador único del claim en vuelo.     |
| `claim_expires_at` | `TIMESTAMPTZ`| Deadline del claim (`NOW()+claimTokenTtlMs`).|
| `claim_worker_id`  | `TEXT`       | ID textual del worker (debug/logs).         |

Constraint de paridad:

```sql
CHECK ((claim_token IS NULL) = (claim_expires_at IS NULL))
```

Dos índices parciales (por expiración y por worker) para que el
cleanup scheduled y las queries de debug no hagan full-scan.

### Semantica

- **Claim.** `claimPending(limit, { token, ttlMs, workerId })` genera
  `token = randomUUID()`, lo graba en la fila junto con
  `claim_expires_at` y `claim_worker_id`, y filtra solo rows con
  `claim_token IS NULL` para no pisar claims de terceros.
- **Ack/fail/ambiguous.** `markAcknowledged(id, docNum, resp, expectedToken)`
  (y análogos) aplican el UPDATE con `WHERE id = $id AND claim_token = $expectedToken`.
  Si la condición no matchea, `RETURNING` viene vacío y la función
  devuelve `null` → el caller detecta `ownership_mismatch` y abandona
  sin tocar el row.
- **Cleanup scheduled.** Cada ~60s, `cleanupExpiredClaims(repo)`
  libera rows cuyo `claim_expires_at < NOW()` devolviéndolos a
  `pending`. Es idempotente: una segunda invocación sobre el mismo
  row no tiene efecto.
- **Inflight recovery heredado.** El sweep original (basado en
  `updated_at < inflightCutoff`) sigue vivo como defensa en
  profundidad: si el cleanup todavía no corrió pero el worker ya
  murió hace tiempo, un segundo worker puede re-reclamar el row
  vía `state='sent' AND updated_at < cutoff`.

### Garantías

1. **Mutual exclusion.** Dos workers no pueden cerrar el mismo row:
   el primero que gana el `UPDATE ... AND claim_token = X` limpia
   `claim_*`; el segundo ve `claim_token` nuevo (o NULL) y falla el
   check, retorna `null`.
2. **Zero doble-escritura local.** Si un ack llega tarde, `null`
   corta la mutación. El POST a SAP sí puede haberse disparado dos
   veces; eso lo deduplica el adapter real vía `idempotency_key`
   (contrato R22 `/Quotations` + `NumAtCard`).
3. **Compat total.** Rows legacy (pre-039) tienen `claim_token =
   NULL` y son invisibles al cleanup. El worker nuevo reclama con
   token; workers externos que corran contra la misma tabla sin
   setear token ven el mismo comportamiento que antes.
4. **Preservación operativa.** Las 18 CF scheduled, el sync de
   stock de 5 min, el auto-confirm de 2 min y el escritor productivo
   no se tocan. Este cambio es interno al worker moderno.

### Config

`SapOutboxWorkerOptions`:

- `claimTokenTtlMs` — default `30_000`. Debe ser `< inflightTtlMs`
  (default `300_000`) para que el cleanup libere antes que el
  recovery heredado tome al row como huérfano.

`createCleanupScheduler(repo, { intervalMs, onSweep, onError })` —
default `intervalMs = 60_000`. Retorna `{ stop() }`.

### Reversión

`modern/packages/db/migrations/039_sap_outbox_claim_token.sql` incluye
el DDL inverso en comentario al final del archivo. El rollback es
seguro porque las columnas son nullables y los índices son parciales;
rows legacy con `NULL` en ambas columnas satisfacen el constraint
trivialmente.
