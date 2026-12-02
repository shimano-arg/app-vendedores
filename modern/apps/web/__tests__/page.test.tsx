import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import HomePage from '../app/page';

// Next 16 Link puede ser importado directo en tests simples.
// Para tests mas avanzados conviene mockear 'next/link'.
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

describe('HomePage', () => {
  it('muestra el titulo principal', () => {
    render(<HomePage />);
    expect(
      screen.getByRole('heading', { name: /App Vendedores Shimano/i, level: 1 }),
    ).toBeInTheDocument();
  });

  it('lista 3 vendedores demo con links a /vendedor/:id', () => {
    render(<HomePage />);
    const links = screen.getAllByRole('link');
    // Varios links (modulos + 3 vendedores demo).
    expect(links.length).toBeGreaterThanOrEqual(3);
    // Debe existir al menos un link al vendedor-1 fixture.
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/vendedor/vendedor-1');
  });

  it('muestra el CTA "Ingresar" apuntando a /login', () => {
    render(<HomePage />);
    // R24 P1.G: ya no se muestra la nota "Scaffold no productivo". Validamos
    // el nuevo CTA que invita a loguearse.
    const links = screen.getAllByRole('link');
    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/login');
  });

  it('describe los 20 módulos en el párrafo introductorio', () => {
    render(<HomePage />);
    // R24 P1.G: enum breve de los 20 módulos (R23 certified).
    expect(screen.getByText(/20 módulos/i)).toBeInTheDocument();
    // Un par de módulos chequeables por texto suelto (no exhaustivo).
    expect(screen.getByText(/pedidos/)).toBeInTheDocument();
    expect(screen.getByText(/lista-espera/)).toBeInTheDocument();
  });
});
