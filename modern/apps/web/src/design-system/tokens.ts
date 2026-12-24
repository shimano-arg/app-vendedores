/**
 * R24 P5.B — Design tokens Shimano App Vendedores (look Apple).
 *
 * Portados desde el inventario visual legacy
 * (`styles/apple-design.css`, v653 piloto minimalista iOS/macOS).
 *
 * El JSON fuente vive en `R24_16_INVENTARIO_VISUAL_LEGACY.md` §1. Esta
 * capa expone:
 *   - objetos tipados para TS,
 *   - un mapping `cssVars` plano (`--sv-color-primary`, etc.) que
 *     `globals.css` consume con `var(--sv-*)`.
 *
 * Reglas:
 *   - No hardcodear hex en componentes; usar tokens o CSS vars.
 *   - Mantener nombres estables (son API publica para downstream).
 *   - No introducir Tailwind/shadcn; CSS vars + inline/style props.
 */

export const colors = {
  primary: '#49A2DA',
  primaryHover: '#2F8ACC',
  bg: '#ffffff',
  bgSecondary: '#f5f5f7',
  card: '#ffffff',
  border: '#e5e5ea',
  borderLight: '#d2d2d7',
  text: '#1d1d1f',
  textSecondary: '#86868b',
  muted: '#86868b',
  // Success/Warning/Danger: no habia valor canonico en apple-design.css.
  // Elegimos neutrales de sistema (iOS semaforo) hasta que el equipo
  // defina valores oficiales.
  success: '#34c759',
  warning: '#ff9f0a',
  danger: '#ff3b30',
  info: '#49A2DA',
  overlay: 'rgba(0, 0, 0, 0.35)',
  focus: 'rgba(73, 162, 218, 0.20)',
} as const;
export type ColorToken = keyof typeof colors;

export const typography = {
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif",
  sizes: {
    xs: '10px',
    sm: '11px',
    base: '14px',
    md: '16px',
    lg: '22px',
    xl: '26px',
  },
  weights: {
    regular: 400,
    semibold: 600,
    bold: 700,
  },
  letterSpacing: {
    tight: '-0.022em',
    normal: '0',
    wide: '0.06em',
  },
} as const;
export type FontSizeToken = keyof typeof typography.sizes;

export const spacing = {
  xs: '2px',
  sm: '4px',
  md: '6px',
  base: '8px',
  lg: '12px',
  xl: '16px',
  '2xl': '20px',
  '3xl': '24px',
  '4xl': '28px',
  '5xl': '36px',
} as const;
export type SpacingToken = keyof typeof spacing;

export const radius = {
  sm: '8px',
  md: '10px',
  lg: '14px',
  xl: '16px',
  pill: '980px',
} as const;
export type RadiusToken = keyof typeof radius;

export const shadow = {
  sm: '0 1px 2px rgba(0, 0, 0, 0.03)',
  md: '0 1px 3px rgba(73, 162, 218, 0.35)',
  lg: '0 24px 48px rgba(0, 0, 0, 0.18), 0 4px 12px rgba(0, 0, 0, 0.08)',
  focus: '0 0 0 3px rgba(73, 162, 218, 0.20)',
} as const;
export type ShadowToken = keyof typeof shadow;

export const transition = {
  fast: '150ms ease-out',
  base: '180ms cubic-bezier(0.32, 0.72, 0, 1)',
  slow: '300ms cubic-bezier(0.32, 0.72, 0, 1)',
} as const;
export type TransitionToken = keyof typeof transition;

export const layout = {
  sidebarWidth: '260px',
  sidebarCollapsedWidth: '72px',
  headerHeight: '56px',
  mobileBottomNavHeight: '64px',
  tapTarget: '44px',
  contentMaxWidth: '1280px',
} as const;

/**
 * Flat mapping listo para inyectar en `:root { ... }`. Cada entrada se
 * convierte en `--sv-${key}`; los componentes consumen con
 * `var(--sv-color-primary)`.
 */
export const cssVars: Readonly<Record<string, string>> = Object.freeze({
  'color-primary': colors.primary,
  'color-primary-hover': colors.primaryHover,
  'color-bg': colors.bg,
  'color-bg-secondary': colors.bgSecondary,
  'color-card': colors.card,
  'color-border': colors.border,
  'color-border-light': colors.borderLight,
  'color-text': colors.text,
  'color-text-secondary': colors.textSecondary,
  'color-muted': colors.muted,
  'color-success': colors.success,
  'color-warning': colors.warning,
  'color-danger': colors.danger,
  'color-info': colors.info,
  'color-overlay': colors.overlay,
  'color-focus': colors.focus,
  'font-family': typography.fontFamily,
  'font-size-xs': typography.sizes.xs,
  'font-size-sm': typography.sizes.sm,
  'font-size-base': typography.sizes.base,
  'font-size-md': typography.sizes.md,
  'font-size-lg': typography.sizes.lg,
  'font-size-xl': typography.sizes.xl,
  'space-xs': spacing.xs,
  'space-sm': spacing.sm,
  'space-md': spacing.md,
  'space-base': spacing.base,
  'space-lg': spacing.lg,
  'space-xl': spacing.xl,
  'space-2xl': spacing['2xl'],
  'space-3xl': spacing['3xl'],
  'space-4xl': spacing['4xl'],
  'space-5xl': spacing['5xl'],
  'radius-sm': radius.sm,
  'radius-md': radius.md,
  'radius-lg': radius.lg,
  'radius-xl': radius.xl,
  'radius-pill': radius.pill,
  'shadow-sm': shadow.sm,
  'shadow-md': shadow.md,
  'shadow-lg': shadow.lg,
  'shadow-focus': shadow.focus,
  'transition-fast': transition.fast,
  'transition-base': transition.base,
  'transition-slow': transition.slow,
  'layout-sidebar-width': layout.sidebarWidth,
  'layout-sidebar-collapsed-width': layout.sidebarCollapsedWidth,
  'layout-header-height': layout.headerHeight,
  'layout-mobile-nav-height': layout.mobileBottomNavHeight,
  'layout-tap-target': layout.tapTarget,
  'layout-content-max-width': layout.contentMaxWidth,
});

/**
 * Serializa `cssVars` al bloque `:root { --sv-k: v; ... }` para inyectar
 * en un `<style>` global o en `globals.css`.
 */
export function toCssRootBlock(vars: Readonly<Record<string, string>> = cssVars): string {
  const body = Object.entries(vars)
    .map(([k, v]) => `  --sv-${k}: ${v};`)
    .join('\n');
  return `:root {\n${body}\n}`;
}

/**
 * Agrupador por si algun consumer quiere ergonomia tipo tema.
 */
export const tokens = {
  colors,
  typography,
  spacing,
  radius,
  shadow,
  transition,
  layout,
  cssVars,
} as const;

export type Tokens = typeof tokens;
