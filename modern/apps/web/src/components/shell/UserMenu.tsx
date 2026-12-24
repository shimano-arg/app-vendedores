/**
 * R24 P5.B — <UserMenu> App Shell Shimano.
 *
 * Avatar circular + email + dropdown. Usa el hook del AuthGuard para
 * leer el user y hacer logout (si existe). Si no hay user, muestra un
 * link a /login.
 */

'use client';

import Link from 'next/link';
import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useLogout, useUser } from '../AuthGuard';
import { colors, radius, shadow, spacing, typography, transition } from '../../design-system/tokens';
import { LogoutIcon } from './icons';

function initialsOf(email: string | null | undefined): string {
  if (!email) return '?';
  const name = email.split('@')[0] ?? email;
  const parts = name.split(/[._-]/).filter(Boolean);
  if (parts.length === 0) return email.slice(0, 2).toUpperCase();
  const first = parts[0]?.[0] ?? '';
  const second = parts[1]?.[0] ?? '';
  return (first + second).toUpperCase() || first.toUpperCase();
}

export function UserMenu() {
  const { user, loading } = useUser();
  const logout = useLogout();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onClick = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) close();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const handleLogout = useCallback(async () => {
    close();
    await logout();
    router.replace('/login');
  }, [logout, close, router]);

  if (loading) {
    return (
      <div
        data-testid="user-menu-loading"
        aria-live="polite"
        style={{
          width: 36,
          height: 36,
          borderRadius: '50%',
          background: colors.bgSecondary,
        }}
      />
    );
  }

  if (!user) {
    return (
      <Link
        href="/login"
        data-testid="user-menu-login"
        className="sv-btn"
        style={{
          textDecoration: 'none',
          borderRadius: radius.pill,
          border: `1px solid ${colors.borderLight}`,
          color: colors.text,
          padding: '6px 14px',
          fontSize: typography.sizes.base,
        }}
      >
        Ingresar
      </Link>
    );
  }

  const email = user.email ?? user.uid;

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <button
        type="button"
        data-testid="user-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: spacing.base,
          background: 'transparent',
          border: 0,
          cursor: 'pointer',
          padding: `${spacing.sm} ${spacing.base}`,
          borderRadius: radius.pill,
          fontFamily: typography.fontFamily,
        }}
      >
        <span
          aria-hidden
          style={{
            width: 32,
            height: 32,
            borderRadius: '50%',
            background: colors.primary,
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: typography.weights.semibold,
            fontSize: typography.sizes.sm,
          }}
        >
          {initialsOf(email)}
        </span>
        <span
          style={{
            fontSize: typography.sizes.base,
            color: colors.text,
            maxWidth: 160,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          data-testid="user-menu-email"
        >
          {email}
        </span>
      </button>

      {open ? (
        <div
          role="menu"
          data-testid="user-menu-dropdown"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 8px)',
            background: colors.card,
            border: `1px solid ${colors.border}`,
            borderRadius: radius.lg,
            boxShadow: shadow.lg,
            minWidth: 220,
            padding: spacing.base,
            zIndex: 100,
            transition: `opacity ${transition.fast}`,
          }}
        >
          <div
            style={{
              padding: `${spacing.base} ${spacing.lg}`,
              fontSize: typography.sizes.sm,
              color: colors.textSecondary,
              borderBottom: `1px solid ${colors.border}`,
              marginBottom: spacing.sm,
            }}
          >
            Sesion iniciada como
            <br />
            <strong style={{ color: colors.text }}>{email}</strong>
          </div>
          <button
            type="button"
            role="menuitem"
            data-testid="user-menu-logout"
            onClick={() => void handleLogout()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.base,
              width: '100%',
              padding: `${spacing.base} ${spacing.lg}`,
              background: 'transparent',
              border: 0,
              cursor: 'pointer',
              fontSize: typography.sizes.base,
              color: colors.text,
              borderRadius: radius.sm,
              textAlign: 'left',
            }}
          >
            <LogoutIcon /> Cerrar sesion
          </button>
        </div>
      ) : null}
    </div>
  );
}
