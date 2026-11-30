import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Navigation, NAV_ITEMS } from '../app/components/Navigation';
import type { Resource } from '@shimano/shared';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const ALL_RESOURCES: readonly Resource[] = [
  'catalog',
  'productos',
  'clientes',
  'vendedores',
  'usuarios',
  'permisos',
  'pedidos',
];

describe('Navigation (admin: todas visibles)', () => {
  it('renderiza los items del menu principal', () => {
    render(<Navigation visibleResources={ALL_RESOURCES} role="admin" />);
    for (const item of NAV_ITEMS) {
      expect(screen.getByRole('link', { name: item.label })).toBeInTheDocument();
    }
  });

  it('cada link apunta al href configurado', () => {
    render(<Navigation visibleResources={ALL_RESOURCES} role="admin" />);
    for (const item of NAV_ITEMS) {
      const link = screen.getByRole('link', { name: item.label });
      expect(link.getAttribute('href')).toBe(item.href);
    }
  });

  it('expone nav con aria-label Principal', () => {
    render(<Navigation visibleResources={ALL_RESOURCES} role="admin" />);
    expect(screen.getByRole('navigation', { name: /Principal/i })).toBeInTheDocument();
  });

  it('data-role=admin', () => {
    render(<Navigation visibleResources={ALL_RESOURCES} role="admin" />);
    const nav = screen.getByRole('navigation');
    expect(nav.getAttribute('data-role')).toBe('admin');
  });
});

describe('Navigation role-based filtering', () => {
  it('reader NO ve usuarios ni permisos', () => {
    render(
      <Navigation
        visibleResources={['catalog', 'productos', 'clientes', 'vendedores', 'pedidos']}
        role="reader"
      />,
    );
    expect(screen.queryByRole('link', { name: 'Usuarios' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Permisos' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Catalogo' })).toBeInTheDocument();
  });

  it('vendedor NO ve usuarios ni permisos', () => {
    render(
      <Navigation
        visibleResources={['catalog', 'productos', 'clientes', 'vendedores', 'pedidos']}
        role="vendedor"
      />,
    );
    expect(screen.queryByRole('link', { name: 'Usuarios' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Vendedores' })).toBeInTheDocument();
  });

  it('vde NO ve vendedores ni usuarios', () => {
    render(
      <Navigation
        visibleResources={['catalog', 'productos', 'clientes', 'pedidos']}
        role="vde"
      />,
    );
    expect(screen.queryByRole('link', { name: 'Vendedores' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Usuarios' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Clientes' })).toBeInTheDocument();
  });

  it('visibleResources=[] solo deja Inicio', () => {
    render(<Navigation visibleResources={[]} role={null} />);
    const links = screen.getAllByRole('link');
    expect(links.length).toBe(1);
    expect(links[0]?.getAttribute('href')).toBe('/');
  });

  it('sin props (anonimo) solo deja Inicio', () => {
    render(<Navigation />);
    const links = screen.getAllByRole('link');
    expect(links.length).toBe(1);
    expect(links[0]?.getAttribute('href')).toBe('/');
    const nav = screen.getByRole('navigation');
    expect(nav.getAttribute('data-role')).toBe('anonymous');
  });

  it('visibleResources=null tratado como anonimo', () => {
    render(<Navigation visibleResources={null} role={null} />);
    const links = screen.getAllByRole('link');
    expect(links.length).toBe(1);
  });
});
