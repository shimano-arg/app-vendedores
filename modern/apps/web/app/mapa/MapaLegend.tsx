import {
  Card,
  colors,
  spacing,
  typography,
} from '../../src/design-system';

/**
 * Leyenda de colores vendedor del mapa.
 *
 * Replica la paleta `VENDOR_COLORS` de MapView.tsx sin importarla
 * (MapView es 'use client', esto es server). Mantener sincronizado
 * si cambia la paleta.
 */
const VENDOR_COLORS = [
  '#49A2DA',
  '#34c759',
  '#ff9f0a',
  '#ff3b30',
  '#af52de',
  '#5ac8fa',
  '#ffcc00',
  '#ff2d55',
  '#00c7be',
  '#8e8e93',
];

function colorForVendor(vendedorId: string): string {
  let hash = 0;
  for (let i = 0; i < vendedorId.length; i++) {
    hash = (hash << 5) - hash + vendedorId.charCodeAt(i);
    hash |= 0;
  }
  return VENDOR_COLORS[Math.abs(hash) % VENDOR_COLORS.length] ?? '#c7c7cc';
}

export interface MapaLegendProps {
  readonly vendedores: readonly string[];
}

export function MapaLegend({ vendedores }: MapaLegendProps) {
  return (
    <Card title="Vendedores" data-testid="mapa-legend">
      <ul
        style={{
          listStyle: 'none',
          padding: 0,
          margin: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: spacing.base,
        }}
      >
        {vendedores.length === 0 ? (
          <li style={{ color: colors.textSecondary, fontSize: typography.sizes.sm }}>
            (Sin vendedores asignados)
          </li>
        ) : null}
        {vendedores.map((v) => (
          <li
            key={v}
            data-testid={`mapa-legend-${v}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: spacing.base,
              fontSize: typography.sizes.sm,
              color: colors.text,
              fontFamily: 'ui-monospace, Menlo, monospace',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 14,
                borderRadius: 7,
                background: colorForVendor(v),
                border: `2px solid ${colors.bg}`,
                boxShadow: '0 0 0 1px rgba(0,0,0,0.1)',
              }}
            />
            {v}
          </li>
        ))}
      </ul>
    </Card>
  );
}
