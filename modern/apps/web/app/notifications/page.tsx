import {
  NotificationListResponseSchema,
  type Notification,
} from '@shimano/shared';
import { getAuthToken } from '../../lib/auth-token';
import { markNotificationReadAction } from './actions';
import { Alert } from '../components/Feedback';
import {
  Badge,
  Button,
  Card,
  colors,
  radius,
  spacing,
  typography,
} from '../../src/design-system';

/**
 * R24 P5.E — /notifications con estilo apple-design.
 *
 * Lista estilo panel iOS:
 *   - Filtros (todas / no leídas) + state + channel.
 *   - Banner con unread count (preserva data-test-id del R20).
 *   - Lista agrupada por fecha (hoy / ayer / mas atras) con card por grupo.
 *   - Boton "Marcar como leída" por item (Server Action).
 *
 * El badge del Header (AppShell) se alimenta de unread count via
 * `notificationBadgeCount` (de momento los layouts no hacen fetch; este
 * bloque dejo el panel expuesto y el counter cuenta inline).
 *
 * Preserva data-testids R20: notifications-banner, notification-row,
 * unread-dot.
 */

type Search = Record<string, string | string[] | undefined>;

async function getNotifications(
  search: Search,
  token: string | undefined,
): Promise<{
  data: Notification[];
  total: number;
  error: string | null;
}> {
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
      headers: token ? { Authorization: `Bearer ${token}` } : {},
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

type StateVariant = 'warning' | 'success' | 'danger' | 'neutral';
const STATE_BADGE: Record<string, StateVariant> = {
  queued: 'warning',
  sent: 'success',
  failed: 'danger',
  skipped: 'neutral',
};

function dayBucket(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Sin fecha';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate();
  if (sameDay(d, today)) return 'Hoy';
  if (sameDay(d, yesterday)) return 'Ayer';
  return d.toISOString().slice(0, 10);
}

export default async function NotificationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Search>;
}) {
  const sp = await searchParams;
  const token = await getAuthToken();
  const { data: allData, total, error } = await getNotifications(sp, token);

  const unreadFilter = typeof sp.unread === 'string' ? sp.unread : undefined;
  const data =
    unreadFilter === '1' ? allData.filter((n) => n.readAt == null) : allData;
  const unread = allData.filter((n) => n.readAt == null).length;

  // Agrupacion por dia.
  const groups = new Map<string, Notification[]>();
  for (const n of data) {
    const bucket = dayBucket(n.createdAt);
    const arr = groups.get(bucket) ?? [];
    arr.push(n);
    groups.set(bucket, arr);
  }

  const flashCode =
    typeof sp.flash === 'string' && sp.flash === 'error'
      ? (typeof sp.flash_code === 'string' ? sp.flash_code : 'desconocido')
      : null;
  const flashOk =
    typeof sp.flash === 'string' && sp.flash === 'leida';

  return (
    <section
      data-testid="notifications-page"
      style={{
        padding: `${spacing['3xl']} ${spacing.xl}`,
        maxWidth: 1100,
        margin: '0 auto',
        fontFamily: typography.fontFamily,
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.lg,
          marginBottom: spacing.xl,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1
            style={{
              margin: 0,
              fontSize: typography.sizes.xl,
              fontWeight: typography.weights.bold,
              color: colors.text,
              letterSpacing: typography.letterSpacing.tight,
            }}
          >
            Notificaciones
          </h1>
          <p
            style={{
              margin: `${spacing.base} 0 0`,
              fontSize: typography.sizes.base,
              color: colors.textSecondary,
            }}
          >
            Cola e historial. Admin ve todo; vendor/vde solo las propias.
          </p>
        </div>
        <div
          data-testid="notifications-badge-inline"
          data-unread-count={unread}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: spacing.base,
            padding: `${spacing.base} ${spacing.lg}`,
            background: unread > 0 ? '#fde5e4' : colors.bgSecondary,
            color: unread > 0 ? '#9b1a13' : colors.textSecondary,
            borderRadius: radius.pill,
            fontSize: typography.sizes.sm,
            fontWeight: typography.weights.semibold,
          }}
        >
          {unread > 0 ? `${unread} sin leer` : 'Todas al día'}
        </div>
      </header>

      {flashCode && (
        <Alert variant="error">
          Error al marcar: <code>{flashCode}</code>
        </Alert>
      )}
      {flashOk && <Alert variant="success">Notificación marcada como leída.</Alert>}

      <Card padded={false} style={{ marginBottom: spacing.xl }}>
        <form
          method="get"
          aria-label="Filtros de notificaciones"
          style={{
            display: 'flex',
            gap: spacing.base,
            alignItems: 'center',
            padding: `${spacing.lg} ${spacing.xl}`,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: 0, borderRadius: radius.pill, overflow: 'hidden' }}>
            <SegmentedLink
              href="/notifications"
              active={unreadFilter !== '1'}
              testId="notifications-filter-all"
            >
              Todas
            </SegmentedLink>
            <SegmentedLink
              href="/notifications?unread=1"
              active={unreadFilter === '1'}
              testId="notifications-filter-unread"
            >
              No leídas ({unread})
            </SegmentedLink>
          </div>

          <select
            name="state"
            defaultValue={typeof sp.state === 'string' ? sp.state : ''}
            aria-label="Estado"
            data-testid="notifications-filter-state"
            style={selectStyle()}
          >
            <option value="">(todos los estados)</option>
            <option value="queued">queued</option>
            <option value="sent">sent</option>
            <option value="failed">failed</option>
            <option value="skipped">skipped</option>
          </select>
          <select
            name="channel"
            defaultValue={typeof sp.channel === 'string' ? sp.channel : ''}
            aria-label="Canal"
            data-testid="notifications-filter-channel"
            style={selectStyle()}
          >
            <option value="">(todos los canales)</option>
            <option value="email">email</option>
            <option value="in_app">in_app</option>
            <option value="push">push</option>
          </select>
          {unreadFilter === '1' ? (
            <input type="hidden" name="unread" value="1" />
          ) : null}
          <Button type="submit" variant="secondary" size="md">
            Aplicar
          </Button>
        </form>
      </Card>

      {error && (
        <div
          role="alert"
          style={{
            padding: spacing.xl,
            background: '#fde5e4',
            color: '#9b1a13',
            border: `1px solid ${colors.danger}`,
            borderRadius: radius.sm,
            marginBottom: spacing.xl,
          }}
        >
          Error cargando notificaciones: {error}
        </div>
      )}

      {!error && (
        <>
          {/* Banner R20 preservado */}
          {unread > 0 && (
            <div
              role="status"
              aria-label="notificaciones sin leer"
              data-test-id="notifications-banner"
              data-unread-count={unread}
              style={{
                background: '#fff3dd',
                border: `1px solid ${colors.warning}`,
                borderRadius: radius.sm,
                padding: `${spacing.lg} ${spacing.xl}`,
                marginBottom: spacing.xl,
                fontSize: typography.sizes.base,
                color: '#a85f00',
              }}
            >
              <strong>{unread}</strong> notificación{unread === 1 ? '' : 'es'} sin leer.
            </div>
          )}

          <p
            style={{
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
              margin: `0 0 ${spacing.lg}`,
            }}
          >
            Mostrando {data.length} de {total} notificaciones.
          </p>

          {data.length === 0 ? (
            <Card>
              <p
                style={{
                  margin: 0,
                  textAlign: 'center',
                  color: colors.textSecondary,
                  fontStyle: 'italic',
                }}
              >
                No hay notificaciones para los filtros actuales.
              </p>
            </Card>
          ) : (
            <div style={{ display: 'grid', gap: spacing.xl }}>
              {[...groups.entries()].map(([bucket, items]) => (
                <Card
                  key={bucket}
                  title={bucket}
                  subtitle={`${items.length} notificación${items.length === 1 ? '' : 'es'}`}
                  padded={false}
                  data-testid={`notifications-group-${bucket.toLowerCase().replace(/\s+/g, '-')}`}
                >
                  <ul
                    style={{
                      listStyle: 'none',
                      padding: 0,
                      margin: 0,
                    }}
                  >
                    {items.map((n) => (
                      <NotificationItem
                        key={n.id}
                        notif={n}
                        filters={{
                          state: typeof sp.state === 'string' ? sp.state : '',
                          channel: typeof sp.channel === 'string' ? sp.channel : '',
                          unread: unreadFilter ?? '',
                        }}
                      />
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function NotificationItem({
  notif,
  filters,
}: {
  readonly notif: Notification;
  readonly filters: { state: string; channel: string; unread: string };
}) {
  const isUnread = notif.readAt == null;
  const stateVariant: StateVariant = STATE_BADGE[notif.state] ?? 'neutral';
  return (
    <li
      data-test-id="notification-row"
      data-notif-id={notif.id}
      data-read={isUnread ? 'false' : 'true'}
      style={{
        padding: `${spacing.lg} ${spacing.xl}`,
        borderBottom: `1px solid ${colors.border}`,
        display: 'flex',
        alignItems: 'flex-start',
        gap: spacing.lg,
        background: isUnread ? '#fbfcff' : colors.card,
      }}
    >
      <div style={{ flexShrink: 0, paddingTop: 6 }}>
        {isUnread ? (
          <span
            aria-label="sin leer"
            data-test-id="unread-dot"
            style={{
              display: 'inline-block',
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: colors.danger,
            }}
          />
        ) : (
          <span
            aria-label="leída"
            style={{
              display: 'inline-block',
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: colors.borderLight,
            }}
          />
        )}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.base,
            flexWrap: 'wrap',
          }}
        >
          <strong
            style={{
              fontSize: typography.sizes.base,
              fontWeight: isUnread
                ? typography.weights.bold
                : typography.weights.semibold,
              color: colors.text,
            }}
          >
            {notif.title}
          </strong>
          <div
            style={{
              display: 'flex',
              gap: spacing.sm,
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <Badge variant={stateVariant}>{notif.state}</Badge>
            <Badge variant="neutral">{notif.channel}</Badge>
          </div>
        </div>
        {notif.body ? (
          <p
            style={{
              margin: `${spacing.sm} 0 0`,
              fontSize: typography.sizes.base,
              color: colors.textSecondary,
              lineHeight: 1.5,
            }}
          >
            {notif.body}
          </p>
        ) : null}
        <div
          style={{
            marginTop: spacing.base,
            display: 'flex',
            gap: spacing.lg,
            alignItems: 'center',
            fontSize: typography.sizes.xs,
            color: colors.textSecondary,
            flexWrap: 'wrap',
          }}
        >
          <code>{notif.type}</code>
          <span>→ {notif.targetEmail ?? notif.targetUid}</span>
          <span>intentos: {notif.attempts}</span>
          <time dateTime={notif.createdAt}>{formatTime(notif.createdAt)}</time>
        </div>
      </div>
      {isUnread ? (
        <form action={markNotificationReadAction} style={{ margin: 0 }}>
          <input type="hidden" name="id" value={notif.id} />
          <input type="hidden" name="state" value={filters.state} />
          <input type="hidden" name="channel" value={filters.channel} />
          <input type="hidden" name="unread" value={filters.unread} />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            data-testid={`notifications-mark-read-${notif.id}`}
          >
            Marcar leída
          </Button>
        </form>
      ) : null}
    </li>
  );
}

function SegmentedLink({
  href,
  active,
  children,
  testId,
}: {
  readonly href: string;
  readonly active: boolean;
  readonly children: React.ReactNode;
  readonly testId: string;
}) {
  return (
    <a
      href={href}
      data-testid={testId}
      data-active={active}
      style={{
        padding: `${spacing.base} ${spacing.lg}`,
        background: active ? colors.primary : colors.bgSecondary,
        color: active ? '#ffffff' : colors.text,
        textDecoration: 'none',
        fontSize: typography.sizes.sm,
        fontWeight: typography.weights.semibold,
        border: `1px solid ${active ? colors.primary : colors.borderLight}`,
        display: 'inline-flex',
        alignItems: 'center',
        gap: spacing.sm,
      }}
    >
      {children}
    </a>
  );
}

function selectStyle() {
  return {
    padding: '9px 12px',
    border: `1px solid ${colors.borderLight}`,
    borderRadius: radius.sm,
    fontSize: typography.sizes.base,
    fontFamily: typography.fontFamily,
    background: colors.card,
    color: colors.text,
    minHeight: 40,
  } as const;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm} UTC`;
  } catch {
    return iso;
  }
}
