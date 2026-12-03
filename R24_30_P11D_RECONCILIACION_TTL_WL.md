# R24 P11.D — Reconciliacion TTL Waitlist (P10.F vs P10.H)

Documento previo a la implementacion. Reconcilia lo que P10.F reportaba
(WL TTL 7d) contra lo que P10.H reportaba (WL + logica 7d/60d).

## 1. Hallazgo

Cuando se grepea en el legacy, aparecen **dos TTLs**, pero **operan sobre
colecciones distintas**:

| TTL | Modulo legacy | Scope real | Que hace |
|---|---|---|---|
| **7d** | `functions/core/waitlist-ttl-core.js` | docs `revision_waitlist` con `source='stock-asignado-batch'` | borra WL + cancela lineas ASIG referenciadas |
| **60d** | `functions/core/asig-ttl-core.js` | **lineas ASIG en `pedidos`** (NO waitlists) | marca line `state='expired'` cuando edad en ASIG > 60d |

La aparente contradiccion P10.F vs P10.H se resuelve asi: **el 60d no es un
TTL de waitlists**, es un TTL de **lineas ASIG en pedidos** ("basura si
no se confirmo en 60d"). P10.H los menciono juntos porque ambos se
ejecutan como CF schedulada, pero el modelo de datos es distinto.

Lo confirma el propio comentario legacy:
> RESERVA_TTL_DAYS (7d) y este TTL_DAYS (60d) ya NO estan en sync — son 2 TTLs
> con proposito distinto: 7d marca "no bloquea stock mas", 60d marca "basura definitiva".

## 2. Tabla por combinacion (source, state) -> TTL

Esta tabla es el **contrato unico de verdad** para el moderno. Se deriva
del comportamiento legacy observado.

| source | state inicial | TTL (dias) | inicio plazo | disparador expiracion | efecto lateral |
|---|---|---|---|---|---|
| `stock-asignado-batch` | `open` | **7** | `created_at` | `expires_at < now` | **liberar ASIG origen** (set `released_at=now`, `released_reason='wl_expired'`) |
| `crear-manual` | `open` | sin TTL automatico | - | nunca (salvo accion manual) | - |
| `excel-revision` | `open` | sin TTL automatico | - | nunca | - |
| cualquiera | `fulfilled` (materializada) | **no expira** | - | - | - |
| cualquiera | `cancelled` | **no expira** | - | - | - |
| cualquiera | `expired` | **terminal** | - | - | - |

Notas:
- `materialized_at IS NOT NULL` <=> `state='fulfilled'` (invariante I3).
- Legacy solo tiene `source='stock-asignado-batch'` con TTL automatico
  explicito. El resto depende de decision manual del vendedor.
- Moderno acepta `fallbackOlderDays` opcional en el worker para
  habilitar una regla simetrica a futuro (ej. 60d para `crear-manual`)
  sin tocar codigo; hoy esta OFF por default.

## 3. Que NO es TTL de waitlists y queda **fuera** de scope P11.D

- **TTL ASIG 60d** en `functions/core/asig-ttl-core.js`. Opera sobre
  `pedidos[].lines[state='ASIG'].asigAt`. No toca `revision_waitlist`.
  Se trata en P11.x correspondiente a ASIG.
- **RESERVA_TTL_DAYS=7** en `functions/core/stock-realmente-disponible.js`.
  Es la "frontera de reserva" (pasado 7d la ASIG deja de bloquear stock
  fisico pero sigue viva para la UI). No es "destruccion", es solo
  un filtro de calculo.

## 4. Efecto lateral critico

Cuando una WL con `source='stock-asignado-batch'` expira, el legacy
tambien **cancela las lineas ASIG** referenciadas en `pedidosOrigenes[]`
(split parcial si qtyAsignada < qtyOpen, cancel entera si ===).

El moderno reemplaza "cancelar la linea del pedido" por "liberar la
fila stock_asignado" via `released_at=now` + `released_reason='wl_expired'`.
Equivalencia conceptual:
- Legacy Firestore mantiene ASIG dentro de `pedidos.lines[]`. Cancelar =
  cambiar `state` del elemento del array.
- Moderno PG separa `stock_asignado` como fila con `released_at`. Liberar =
  set `released_at`, con razon trazada.
- En ambos, el efecto neto es: stock vuelve al pool disponible.

## 5. Decisiones

- **TTL por `source`** — la tabla WAITLIST_TTL_BY_SOURCE expone solo el
  caso legacy real (`stock-asignado-batch: 7`). Agregar entradas nuevas
  es un cambio explicito, no implicito.
- **No borrar filas** — se marca `state='expired'` + `expired_at`.
  Preserva trazabilidad para auditoria (quien, cuando, por que).
- **Vista `waitlists_active`** excluye state in (expired, cancelled,
  fulfilled). Endpoints operativos deben leer de la vista o filtrar.
- **Unicidad** — se agrega unique partial index `(vendedor_id, cliente_id)
  WHERE state='open'` (deuda R15 §58).
- **Reloj controlado** — `nowIso` se propaga a repo y worker. Ningun
  uso de `Date.now()` escondido en la ruta critica del TTL.

## 6. Diferencia P10.F vs P10.H resuelta

- P10.F dijo "WL TTL 7d" — correcto para la WL que importa (source
  `stock-asignado-batch`).
- P10.H dijo "WL + logica 7d/60d" — el 60d NO es WL, es ASIG en pedidos.
  Se reporta aparte.

Ambos reportes son compatibles. P11.D implementa el 7d con trazabilidad.
