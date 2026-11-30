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

  it('muestra la nota de scaffold no productivo', () => {
    render(<HomePage />);
    expect(screen.getByText(/Scaffold no productivo/i)).toBeInTheDocument();
  });
});
