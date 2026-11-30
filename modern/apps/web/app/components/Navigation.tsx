import Link from 'next/link';

/**
 * Navegacion global del scaffold.
 * Server Component estatico (no hooks de cliente).
 *
 * Replica el sidebar/menu de index.html actual pero portado a App Router.
 * Pensado para extenderse con role-based nav (VDI/VDE/admin) cuando llegue
 * la capa de auth.
 */
export const NAV_ITEMS: ReadonlyArray<{ href: string; label: string }> = [
  { href: '/', label: 'Inicio' },
  { href: '/catalog', label: 'Catalogo (auth)' },
  { href: '/productos', label: 'Productos (legacy)' },
  { href: '/clientes', label: 'Clientes' },
  { href: '/vendedor', label: 'Vendedores' },
];

export function Navigation() {
  return (
    <nav
      aria-label="Principal"
      style={{
        display: 'flex',
        gap: '1rem',
        padding: '0.75rem 1rem',
        borderBottom: '1px solid #ddd',
        background: '#fafafa',
      }}
    >
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          style={{ textDecoration: 'none', color: '#111' }}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
