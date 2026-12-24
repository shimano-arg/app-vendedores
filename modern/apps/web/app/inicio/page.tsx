/**
 * R20 Frente A — /inicio (landing autenticado).
 *
 * Es una pagina Server Component basica que muestra:
 *   - h1 con "Inicio" para que el smoke e2e lo detecte.
 *   - Lista de los 15+ modulos (links) para que la navegacion sea
 *     obvia a partir del login.
 *   - El email y rol del usuario autenticado (via /api/me del Hono API
 *     usando la cookie sv_token).
 *
 * Esta pagina NO es la unica landing; "/" sigue existiendo para
 * compatibilidad con la ruta vieja. Despues del login redirigimos a
 * /inicio porque es la URL que mejor describe lo que ve el user.
 */

import Link from 'next/link';
import { cookies } from 'next/headers';

export const dynamic = 'force-dynamic';

interface MeResponse {
  readonly userId: string;
  readonly email: string | null;
  readonly role: string;
  readonly vendorKey: string | null;
  readonly authMode: 'dev-emulator' | 'prod';
}

async function fetchMe(): Promise<MeResponse | null> {
  const token = (await cookies()).get('sv_token')?.value;
  if (!token) return null;
  const apiBase =
    process.env.NEXT_PUBLIC_API_BASE_URL ??
    process.env.API_BASE_URL ??
    'http://localhost:3001';
  try {
    const res = await fetch(`${apiBase}/api/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as MeResponse;
  } catch {
    return null;
  }
}

const MODULOS: readonly { href: string; label: string }[] = [
  { href: '/clientes', label: 'Clientes' },
  { href: '/productos', label: 'Productos' },
  { href: '/pedidos', label: 'Pedidos' },
  { href: '/lista-de-espera', label: 'Lista de Espera' },
  { href: '/backorder', label: 'Backorder' },
  { href: '/reparto', label: 'Reparto' },
  { href: '/stock-asignado', label: 'Stock Asignado' },
  { href: '/planner', label: 'Planner' },
  { href: '/forecast', label: 'Forecast' },
  { href: '/targets', label: 'Targets' },
  { href: '/seguimiento', label: 'Seguimiento' },
  { href: '/notifications', label: 'Notificaciones' },
  { href: '/admin', label: 'Administracion' },
  { href: '/exportaciones', label: 'Exportaciones' },
  { href: '/vendedor', label: 'Vendedores' },
];

export default async function InicioPage() {
  const me = await fetchMe();
  return (
    <section
      data-testid="inicio-section"
      style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}
    >
      <h1 data-testid="inicio-heading">Inicio</h1>
      {me ? (
        <p data-testid="user-banner">
          Sesion activa como <strong>{me.email ?? '(sin email)'}</strong>{' '}
          ({me.role})
        </p>
      ) : (
        <p data-testid="user-banner-anon">Sin sesion activa (vista publica).</p>
      )}
      <h2>Modulos disponibles</h2>
      <ul data-testid="inicio-modulos">
        {MODULOS.map((m) => (
          <li key={m.href}>
            <Link href={m.href} data-testid={`link-${m.href.replace(/\//g, '-').replace(/^-/, '')}`}>
              {m.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
