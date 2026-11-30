# ADR-0006 (DT-001): Reemplazo de Firestore onSnapshot

- **Estado**: Propuesta
- **Fecha**: 2026-11-30
- **Decisores**: owner
- **Relacionado**: ADR-0003 (Postgres), `feedback_snapshot_projection_completeness.md`

## Contexto

La app actual usa Firestore `onSnapshot` en ~40 lugares del `index.html`:
- Pedidos del vendedor logeado (reactive).
- Stock por SKU.
- Panel de control (Kanban Planner).
- Notificaciones (toast al confirmar).

Al mover a Postgres (ADR-0003) perdemos el listener nativo. Opciones de
reemplazo evaluadas:

## Opciones consideradas

| Tecnica | Latencia | Scaling | Conexiones | Costo | Complejidad |
|---------|----------|---------|------------|-------|-------------|
| **A. Postgres LISTEN/NOTIFY -> SSE** | ~100ms | 1 LISTEN por Cloud Run instancia | 1 por instancia | $0 | baja |
| B. WebSockets (ws) con Postgres LISTEN | ~50ms | igual + sticky sessions | 1 por client | $0 + mas CPU | media |
| C. Kafka / Pub/Sub -> SSE | ~200ms | horizontal infinito | fanout en Pub/Sub | ~USD 5/mes | alta |
| D. Supabase Realtime | ~80ms | gestionado | gestionado | USD 25/mes | baja |
| E. Polling cada 2s | 1-2s | trivial | HTTP | $0 (reads cacheados) | trivial |

## Decision

Adoptamos **A. Postgres LISTEN/NOTIFY + Server-Sent Events** como default,
con **E. Polling** como fallback para clientes detras de proxies hostiles.

## Diseno

```
cliente (EventSource /sse/pedidos?vendedorId=v1)
    |
    v
Cloud Run API (Hono)
    |
    v
Postgres LISTEN pedidos_channel
    ^
    | NOTIFY (via trigger notify_pedido_change, ya definido en 001_init.sql)
    |
INSERT/UPDATE pedidos
```

### Sketch tipico de la ruta

```ts
// apps/api/src/routes/sse.ts (ejemplo futuro, NO en este scaffold)
import { streamSSE } from 'hono/streaming';

app.get('/sse/pedidos', async (c) => {
  const vendedorId = c.req.query('vendedorId');
  return streamSSE(c, async (stream) => {
    const client = await pool.connect();
    await client.query('LISTEN pedidos_channel');
    client.on('notification', async (msg) => {
      if (!msg.payload) return;
      const payload = JSON.parse(msg.payload);
      if (payload.vendedor_id !== vendedorId) return;
      await stream.writeSSE({ data: msg.payload, event: 'pedido' });
    });
    stream.onAbort(() => {
      client.query('UNLISTEN pedidos_channel').catch(() => {});
      client.release();
    });
  });
});
```

### Snapshot inicial

El primer connect carga `GET /pedidos?vendedorId=X` (REST), luego solo
diffs vienen por SSE. Esto evita el anti-pattern de `onSnapshot` que
siempre reemitia todo el set.

## Justificacion

- **$0 adicional**: LISTEN/NOTIFY es gratis en Cloud SQL.
- **Simplicidad operativa**: no sumamos Kafka/Pub/Sub ni Supabase.
- **SSE sobre WS**: no necesita sticky sessions en Cloud Run, pasa por
  cualquier proxy HTTP/1.1, se reconecta solo (`EventSource`).
- **Payload del NOTIFY es pequeno** (solo id + state): el cliente invalida y
  recarga via REST el documento completo. Patron similar a GraphQL
  subscription-triggers.

## Consecuencias

### Positivas
- Un solo backend TCP: Postgres. Menos piezas moviles.
- Costos predecibles, no crece linealmente con reads.

### Negativas
- Max ~100 LISTEN concurrentes por instancia Postgres antes de saturar
  `max_connections`. Con 10 vendedores conectados y 3 Cloud Run instancias:
  OK. Con 100 vendedores: hay que pasar a opcion C.
- Payload NOTIFY limitado a 8000 bytes (postgres default); mitigado con el
  diseno "solo id + state".
- Reconexion SSE no garantiza "exactly-once"; cliente debe hacer `lastEventId`
  para catch-up.

## Mitigaciones

- Metricas: contar LISTEN activos por pid en Postgres (`pg_stat_activity`).
- Alertar si >70% de `max_connections` usado.
- Documentar en `README.md` el patron snapshot + diff.
- Preparar migracion a Pub/Sub si saturamos (interfaz `RealtimeBroker`).

## Criterio de revision

Revisar esta ADR cuando:
- Haya >50 clientes concurrentes.
- O el p95 de latencia SSE supere 500ms.
- O Cloud SQL conexiones > 70% sostenido 15 min.
