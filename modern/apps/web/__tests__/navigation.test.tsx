import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Navigation, NAV_ITEMS } from '../app/components/Navigation';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

describe('Navigation', () => {
  it('renderiza los items del menu principal', () => {
    render(<Navigation />);
    for (const item of NAV_ITEMS) {
      expect(screen.getByRole('link', { name: item.label })).toBeInTheDocument();
    }
  });

  it('cada link apunta al href configurado', () => {
    render(<Navigation />);
    for (const item of NAV_ITEMS) {
      const link = screen.getByRole('link', { name: item.label });
      expect(link.getAttribute('href')).toBe(item.href);
    }
  });

  it('expone nav con aria-label Principal', () => {
    render(<Navigation />);
    expect(screen.getByRole('navigation', { name: /Principal/i })).toBeInTheDocument();
  });
});
