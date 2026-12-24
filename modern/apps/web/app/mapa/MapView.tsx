'use client';

/**
 * R24 P5.D — Mapa Argentina con Leaflet 1.9.4 + MarkerCluster 1.5.3.
 *
 * Replica el pane mapa del legacy:
 *   - preferCanvas: true (polygonos en canvas, evita lag con 500+ paths).
 *   - zoom [4, 14], maxBounds Argentina (-22 a -56 lat, -76 a -52 lng).
 *   - maxBoundsViscosity 0.7 (resistencia blanda al pan fuera de bounds).
 *   - 2 layers: deptLayer (527 departamentos coloreados por vendedor
 *     asignado) + provLayer (23 provincias outline).
 *   - Markers de clientes agrupados por MarkerCluster.
 *   - Filtros via props (vendedorId, provincia, tipo).
 *   - Click provincia: zoom + fit bounds. Click marker: popup con link.
 *   - Tiles: OpenStreetMap (default Leaflet), nunca Google Maps.
 *
 * La carga de leaflet se hace dinamicamente (SSR-safe): el modulo rompe
 * en Node porque accede window/document a import-time. useEffect garantiza
 * client-side only.
 */

import { useEffect, useRef, useState } from 'react';
import type { Cliente } from '@shimano/shared';
import type * as LeafletNS from 'leaflet';

export interface ClienteWithGeo extends Cliente {
  readonly lat?: number | null;
  readonly lng?: number | null;
}

export interface MapViewProps {
  readonly clientes: readonly ClienteWithGeo[];
  readonly vendedorFilter?: string;
  readonly provinciaFilter?: string;
}

/**
 * Paleta estable de colores por vendedor (hash consistente).
 * 10 colores base; si hay mas vendedores se repiten.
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

function colorForVendor(vendedorId: string | null | undefined): string {
  if (!vendedorId) return '#c7c7cc';
  let hash = 0;
  for (let i = 0; i < vendedorId.length; i++) {
    hash = (hash << 5) - hash + vendedorId.charCodeAt(i);
    hash |= 0;
  }
  return VENDOR_COLORS[Math.abs(hash) % VENDOR_COLORS.length] ?? '#c7c7cc';
}

interface GeoFeatureProps {
  readonly prov?: string;
  readonly dept?: string;
  readonly name?: string;
}

export function MapView({
  clientes,
  vendedorFilter,
  provinciaFilter,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<unknown>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [error, setError] = useState<string | null>(null);
  const [markerCount, setMarkerCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let cleanupFns: Array<() => void> = [];

    (async () => {
      try {
        // Import dinamico: Leaflet rompe en SSR (accede a window a top-level).
        const L = (await import('leaflet')).default ?? (await import('leaflet'));
        // Importar CSS de Leaflet
        await import('leaflet/dist/leaflet.css');
        // MarkerCluster
        await import('leaflet.markercluster');
        await import('leaflet.markercluster/dist/MarkerCluster.css');
        await import('leaflet.markercluster/dist/MarkerCluster.Default.css');

        if (cancelled || !containerRef.current) return;

        const map = (L as typeof LeafletNS).map(containerRef.current, {
          preferCanvas: true,
          zoomControl: true,
          minZoom: 4,
          maxZoom: 14,
          maxBounds: [
            [-22, -76],
            [-56, -52],
          ],
          maxBoundsViscosity: 0.7,
        }).setView([-38, -64], 5);

        mapRef.current = map;

        (L as typeof LeafletNS).tileLayer(
          'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
          {
            attribution:
              '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            subdomains: 'abc',
            maxZoom: 19,
            updateWhenZooming: false,
            updateWhenIdle: true,
            keepBuffer: 4,
          },
        ).addTo(map);

        // Cargar geo.json (999 KB). Cache del browser lo sirve en subsecuentes.
        const geoRes = await fetch('/geo.json');
        if (!geoRes.ok) {
          throw new Error(`geo.json HTTP ${geoRes.status}`);
        }
        const geo = (await geoRes.json()) as GeoJSON.FeatureCollection;

        // Filtrar Antartida (prov especial que distorsiona bounds).
        const filteredFeatures = geo.features.filter((f) => {
          const props = (f.properties ?? {}) as GeoFeatureProps;
          const name = (props.prov ?? props.name ?? '').toUpperCase();
          return !name.includes('ANTAR');
        });

        // Separar provincias (dept vacio) de departamentos.
        const deptFeatures = filteredFeatures.filter((f) => {
          const props = (f.properties ?? {}) as GeoFeatureProps;
          return props.dept && props.dept.length > 0;
        });
        const provFeatures = filteredFeatures.filter((f) => {
          const props = (f.properties ?? {}) as GeoFeatureProps;
          return !props.dept || props.dept.length === 0;
        });

        // Agrupar vendedores por departamento. En este scaffold no hay
        // mapping real cliente <-> depto; usamos el primer cliente con
        // lat/lng de esa provincia como aproximacion visual.
        const vendedorByProv = new Map<string, string>();
        for (const c of clientes) {
          if (c.provincia && c.vendedorId) {
            if (!vendedorByProv.has(c.provincia)) {
              vendedorByProv.set(c.provincia, c.vendedorId);
            }
          }
        }

        (L as typeof LeafletNS).geoJSON(
          {
            type: 'FeatureCollection',
            features: deptFeatures,
          } as GeoJSON.FeatureCollection,
          {
            style: (feat) => {
              const props = (feat?.properties ?? {}) as GeoFeatureProps;
              const vendor = vendedorByProv.get(props.prov ?? '') ?? null;
              const color = colorForVendor(vendor);
              return {
                color: '#86868b',
                weight: 0.5,
                opacity: 0.6,
                fillColor: color,
                fillOpacity: 0.2,
              };
            },
            onEachFeature: (feat, layer) => {
              const props = (feat?.properties ?? {}) as GeoFeatureProps;
              const name = `${props.dept ?? ''} (${props.prov ?? ''})`;
              layer.bindTooltip(name, { direction: 'top', sticky: true });
            },
          },
        ).addTo(map);

        (L as typeof LeafletNS).geoJSON(
          {
            type: 'FeatureCollection',
            features: provFeatures,
          } as GeoJSON.FeatureCollection,
          {
            style: {
              color: '#1d1d1f',
              weight: 1.2,
              opacity: 0.8,
              fillOpacity: 0,
            },
            onEachFeature: (feat, layer) => {
              const props = (feat?.properties ?? {}) as GeoFeatureProps;
              const name = props.prov ?? props.name ?? 'Provincia';
              layer.bindTooltip(name, { direction: 'top', sticky: true });
              layer.on('click', (e) => {
                const bounds = (
                  e.target as LeafletNS.Layer & {
                    getBounds?: () => LeafletNS.LatLngBounds;
                  }
                ).getBounds?.();
                if (bounds) map.fitBounds(bounds, { padding: [20, 20] });
              });
            },
          },
        ).addTo(map);

        // Markers: usar MarkerCluster para no saturar el canvas.
        const MC = (L as typeof LeafletNS & { markerClusterGroup?: unknown }).markerClusterGroup;
        const cluster = typeof MC === 'function'
          ? (MC as () => LeafletNS.LayerGroup)()
          : (L as typeof LeafletNS).layerGroup();

        let count = 0;
        for (const c of clientes) {
          // Filtros aplicados client-side (asi el map responde en vivo sin reload).
          if (vendedorFilter && c.vendedorId !== vendedorFilter) continue;
          if (provinciaFilter && c.provincia !== provinciaFilter) continue;
          if (
            typeof c.lat !== 'number' ||
            typeof c.lng !== 'number' ||
            Number.isNaN(c.lat) ||
            Number.isNaN(c.lng)
          )
            continue;

          const color = colorForVendor(c.vendedorId);
          const marker = (L as typeof LeafletNS).circleMarker(
            [c.lat, c.lng],
            {
              radius: 6,
              color: '#fff',
              weight: 1.5,
              fillColor: color,
              fillOpacity: 0.9,
            },
          );
          marker.bindPopup(
            `<div style="font-family: -apple-system, system-ui, sans-serif; font-size: 13px; line-height: 1.4;">
               <strong>${escapeHtml(c.razonSocial)}</strong><br/>
               <code>${escapeHtml(c.cardCode ?? '(pre-SAP)')}</code><br/>
               ${escapeHtml(c.provincia ?? '')} / ${escapeHtml(c.localidad ?? '')}<br/>
               <a href="/clientes/${encodeURIComponent(c.id)}" style="color: #49A2DA;">Ver detalle →</a>
             </div>`,
            { maxWidth: 260 },
          );
          cluster.addLayer(marker);
          count++;
        }
        map.addLayer(cluster);
        setMarkerCount(count);

        // Si hay un filtro de provincia, hacer fit a esa prov.
        if (provinciaFilter) {
          const target = provFeatures.find((f) => {
            const props = (f.properties ?? {}) as GeoFeatureProps;
            return (props.prov ?? props.name) === provinciaFilter;
          });
          if (target) {
            const tempLayer = (L as typeof LeafletNS).geoJSON(target);
            map.fitBounds(tempLayer.getBounds(), { padding: [20, 20] });
          }
        }

        cleanupFns.push(() => {
          map.remove();
        });
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'map_error');
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      for (const fn of cleanupFns) fn();
      cleanupFns = [];
    };
  }, [clientes, vendedorFilter, provinciaFilter]);

  return (
    <div
      data-testid="mapa-container"
      style={{
        position: 'relative',
        height: '70vh',
        minHeight: 500,
        borderRadius: 14,
        overflow: 'hidden',
        border: '1px solid #e5e5ea',
      }}
    >
      <div
        ref={containerRef}
        data-testid="mapa-leaflet"
        aria-label="Mapa Argentina con clientes Shimano"
        style={{ width: '100%', height: '100%' }}
      />
      {status === 'loading' && (
        <div
          data-testid="mapa-loading"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(255,255,255,0.75)',
            fontFamily: '-apple-system, system-ui, sans-serif',
            color: '#86868b',
          }}
        >
          Cargando mapa...
        </div>
      )}
      {status === 'error' && (
        <div
          role="alert"
          data-testid="mapa-error"
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            padding: '8px 12px',
            background: '#fde5e4',
            color: '#9b1a13',
            borderRadius: 8,
            fontSize: 13,
          }}
        >
          Error cargando mapa: {error ?? 'desconocido'}
        </div>
      )}
      {status === 'ready' && (
        <div
          data-testid="mapa-marker-count"
          style={{
            position: 'absolute',
            bottom: 12,
            right: 12,
            padding: '4px 10px',
            background: 'rgba(255,255,255,0.9)',
            border: '1px solid #e5e5ea',
            borderRadius: 980,
            fontSize: 12,
            fontFamily: '-apple-system, system-ui, sans-serif',
            color: '#1d1d1f',
          }}
        >
          {markerCount} clientes en el mapa
        </div>
      )}
    </div>
  );
}

function escapeHtml(s: string | null | undefined): string {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
