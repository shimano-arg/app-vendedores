import { NotificationListResponseSchema, type Notification } from '@shimano/shared';

/**
 * R15 §9 Bloque C — Modulo 7 Notificaciones.
 *
 * Admin view: lista cola + historial (filtrable por state, type, channel).
 * Scope reducido:
 *   - Lectura ONLY. El POST /notifications/send es internal.
 *   - Sin token real (scaffold).
 */

type Search = Record<string, string | string[] | undefined>;

async function getNotifications(
  search: Search,
): Promise<{ data: Notification[]; total: number; error: string | null }> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  const params = new URLSearchParams();
  const state = typeof search.state === 'string' ? search.state : undefined;
  const type = typeof search.type === 'string' ? search.type : undefined;
  const channel = typeof search.channel === 'string' ? search.channel : undefined;
  if (state) params.set('state', state);
  if (type) params.set('type', type);
  if (channel) params.set('channel', channel);

  try {
    const res = await fetch(`${apiBase}/notifications?${params.toString()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return { data: [], total: 0, error: `API ${res.status}` };
    const json = await res.json();
    const parsed = NotificationListResponseSchema.safeParse(json);
    if (!parsed.success) return { data: [], total: 0, error: 'payload_invalido' };
    return { data: parsed.data.data, total: parsed.data.total, error: null };
  } catch (err) {
    return {
      data: [],
      total: 0,
      error: err instanceof Error ? err.message : 'fetch_failed',
    };
  }
}

const STATE_COLORS: Record<string, string> = {
  queued: '#f59e0b',
  sent: '#10b981',
  failed: '#ef4444',
  skipped: '#6b7280',
};

export default async function NotificationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const { data, total, error } = await getNotifications(sp);

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Notificaciones</h1>
      <p style={{ color: '#666' }}>
        Cola + historial. Admin ve todo; vendor/VDE solo las propias.
      </p>

      <form method="get" style={{ marginBottom: '1rem', display: 'flex', gap: 8 }}>
        <select name="state" defaultValue={sp.state as string | undefined} aria-label="Estado">
          <option value="">(Todos los estados)</option>
          <option value="queued">queued</option>
          <option value="sent">sent</option>
          <option value="failed">failed</option>
          <option value="skipped">skipped</option>
        </select>
        <select name="channel" defaultValue={sp.channel as string | undefined} aria-label="Canal">
          <option value="">(Todos los canales)</option>
          <option value="email">email</option>
          <option value="in_app">in_app</option>
          <option value="push">push</option>
        </select>
        <button type="submit" style={{ padding: '0.5rem 1rem' }}>
          Filtrar
        </button>
      </form>

      {error && (
        <p role="alert" style={{ color: '#b00' }}>
          Error cargando notificaciones: {error}
        </p>
      )}

      {!error && (
        <>
          {/* R20 §11 — Banner con unread count. */}
          {(() => {
            const unread = data.filter((n) => n.readAt == null).length;
            if (unread === 0) return null;
            return (
              <div
                role="status"
                aria-label="notificaciones sin leer"
                data-test-id="notifications-banner"
                data-unread-count={unread}
                style={{
                  background: '#fef3c7',
                  border: '1px solid #f59e0b',
                  borderRadius: 6,
                  padding: '0.75rem 1rem',
                  marginBottom: '1rem',
                  fontSize: 14,
                }}
              >
                <strong>{unread}</strong> notificacion{unread === 1 ? '' : 'es'} sin leer.
              </div>
            );
          })()}
          <p>
            Mostrando {data.length} de {total} notificaciones.
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #ddd', textAlign: 'left' }}>
                <th style={{ padding: 8 }}>State</th>
                <th style={{ padding: 8 }}>Read</th>
                <th style={{ padding: 8 }}>Type</th>
                <th style={{ padding: 8 }}>Channel</th>
                <th style={{ padding: 8 }}>Target</th>
                <th style={{ padding: 8 }}>Title</th>
                <th style={{ padding: 8 }}>Attempts</th>
                <th style={{ padding: 8 }}>Created</th>
              </tr>
            </thead>
            <tbody>
              {data.map((n) => (
                <tr
                  key={n.id}
                  data-test-id="notification-row"
                  data-notif-id={n.id}
                  data-read={n.readAt == null ? 'false' : 'true'}
                  style={{ borderBottom: '1px solid #eee' }}
                >
                  <td style={{ padding: 8 }}>
                    <span
                      style={{
                        background: STATE_COLORS[n.state] ?? '#ccc',
                        color: '#fff',
                        padding: '2px 8px',
                        borderRadius: 4,
                        fontSize: 12,
                      }}
                    >
                      {n.state}
                    </span>
                  </td>
                  <td style={{ padding: 8 }}>
                    {n.readAt == null ? (
                      <span
                        aria-label="sin leer"
                        data-test-id="unread-dot"
                        style={{
                          display: 'inline-block',
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: '#ef4444',
                        }}
                      />
                    ) : (
                      <span
                        aria-label="leida"
                        style={{
                          fontSize: 11,
                          color: '#6b7280',
                        }}
                      >
                        {new Date(n.readAt).toISOString().slice(0, 10)}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: 8 }}>
                    <code>{n.type}</code>
                  </td>
                  <td style={{ padding: 8 }}>{n.channel}</td>
                  <td style={{ padding: 8 }}>{n.targetEmail ?? n.targetUid}</td>
                  <td style={{ padding: 8 }}>{n.title}</td>
                  <td style={{ padding: 8 }}>{n.attempts}</td>
                  <td style={{ padding: 8, color: '#888', fontSize: 12 }}>
                    {n.createdAt}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
