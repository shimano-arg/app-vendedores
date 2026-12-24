'use client';

import Link from 'next/link';
import { useState, useCallback, useEffect, useRef } from 'react';
import type { NavItem } from '@shimano/shared';

/**
 * R17 Frente E — Drawer colapsable para viewports <768px.
 *
 * Client Component (necesita estado). El layout root sigue usando
 * <Navigation /> (server component) como vista desktop; este MobileNav se
 * monta en paralelo y CSS decide cual se muestra.
 *
 * A11y:
 *  - Boton toggle con aria-expanded/aria-controls.
 *  - Drawer con role="navigation" + aria-label.
 *  - Trap de foco al abrir: cuando se abre, focus al primer link; Escape
 *    cierra.
 */
export function MobileNav({ items }: { readonly items: readonly NavItem[] }) {
  const [open, setOpen] = useState(false);
  const firstLinkRef = useRef<HTMLAnchorElement | null>(null);

  const toggle = useCallback(() => setOpen((o) => !o), []);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    firstLinkRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="sv-btn sv-nav-drawer-toggle"
        aria-expanded={open}
        aria-controls="sv-mobile-drawer"
        aria-label={open ? 'Cerrar menu' : 'Abrir menu'}
        onClick={toggle}
      >
        {open ? 'Cerrar' : 'Menu'}
      </button>
      <nav
        id="sv-mobile-drawer"
        className="sv-nav-drawer"
        aria-label="Menu principal (mobile)"
        hidden={!open}
      >
        {items.map((item, i) => (
          <Link
            key={item.href}
            href={item.href}
            ref={i === 0 ? firstLinkRef : null}
            onClick={close}
            className="sv-btn"
            style={{ justifyContent: 'flex-start' }}
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </>
  );
}
