/**
 * R24 P5.B — <SearchInput> Shimano design-system.
 *
 * Variante del Input con icono de lupa (SVG inline), rol "search".
 */

import type { CSSProperties } from 'react';
import { Input, type InputProps } from './Input';
import { colors } from './tokens';

export interface SearchInputProps extends Omit<InputProps, 'type'> {
  readonly 'data-testid'?: string;
}

const iconStyle: CSSProperties = {
  width: 16,
  height: 16,
  color: colors.textSecondary,
  flexShrink: 0,
};

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style={iconStyle} aria-hidden="true">
      <circle cx="11" cy="11" r="7" strokeWidth="2" />
      <path d="M21 21l-4.3-4.3" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function SearchInput(props: SearchInputProps) {
  return (
    <Input
      type="search"
      role="searchbox"
      placeholder={props.placeholder ?? 'Buscar...'}
      leading={<SearchIcon />}
      {...props}
    />
  );
}
