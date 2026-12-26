/**
 * Pantalla "Análisis de Cartera por Vendedor". Mismos ids, clases y textos que
 * el modal de index.html: los estilos (index.html, apple-*.css y mobile.css)
 * dependen de ellos.
 */
import { type CSSProperties, type MouseEvent, useEffect, useRef, useState } from 'react';
import { labelForFichaField } from '../../pure/ficha-cliente-labels.js';
import { fmtMoney } from '../../shared/cartera/importes';
import type {
  ClienteCartera,
  ContadoresCartera,
  DocCartera,
  FiltroCartera,
} from '../../shared/cartera/tipos';
import {
  COLUMNAS,
  cantidad,
  diaMes,
  filasVisibles,
  ordenarPor,
  TARJETAS,
  VENDEDORES,
  VISTA_INICIAL,
  type Vista,
} from '../../shared/cartera/vista';
import type { DatosCartera } from './datos';
import { exportar } from './excel';

export interface PropsCartera {
  datos: DatosCartera;
  /** Si es vendedor, la única cartera que puede ver. `undefined` = puede elegir. */
  propio: string | null | undefined;
  /** Cambia en cada apertura: al reabrir se revisa si hay una foto nueva. */
  apertura: number;
  onCerrar(): void;
  /** No se pudo leer: la app abre la pantalla vieja con el mismo vendedor. */
  onFalla(e: unknown, vendedor: string): void;
}

type Estado = 'sin_elegir' | 'cargando' | 'sin_datos' | 'lista';
const ESPERA_BUSQUEDA_MS = 300;
const AVISO = {
  sin_elegir: 'Elegí un vendedor para ver su cartera.',
  sin_datos:
    'Sin cartera para este vendedor. Verificá assignedVendor en client_master o esperá al próximo snapshot (04:00 ART).',
};
const OCULTO: CSSProperties = { display: 'none' };

export function PantallaCartera({ datos, propio, apertura, onCerrar, onFalla }: PropsCartera) {
  const esVendedor = propio !== undefined;
  const propioValido = propio && VENDEDORES.has(propio) ? propio : '';
  const [opciones, setOpciones] = useState<string[]>(propioValido ? [propioValido] : []);
  const [vendedor, setVendedor] = useState(propioValido);
  const [estado, setEstado] = useState<Estado>(propioValido ? 'cargando' : 'sin_elegir');
  const [doc, setDoc] = useState<DocCartera | null>(null);
  const [vista, setVista] = useState<Vista>(VISTA_INICIAL);
  const [texto, setTexto] = useState('');
  const falla = useRef(onFalla);
  falla.current = onFalla;

  // La lista de vendedores se pide una vez; si no se pudo, se reintenta al reabrir.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `apertura` dispara el reintento.
  useEffect(() => {
    if (esVendedor || opciones.length > 0) return;
    let vigente = true;
    datos.vendedores().then(
      (v) => vigente && setOpciones(v),
      (e) => vigente && falla.current(e, '')
    );
    return () => {
      vigente = false;
    };
  }, [datos, esVendedor, apertura]);

  // `datos` no repite pedidos: al reabrir solo va a la red si ya corresponde otra foto.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `apertura` revisa si hay foto nueva.
  useEffect(() => {
    if (!vendedor) return;
    let vigente = true;
    datos.leer(vendedor).then(
      (d) => {
        if (!vigente) return;
        if (d) setDoc(d);
        setEstado(d ? 'lista' : 'sin_datos');
      },
      (e) => vigente && falla.current(e, vendedor)
    );
    return () => {
      vigente = false;
    };
  }, [datos, vendedor, apertura]);

  useEffect(() => {
    const t = setTimeout(() => setVista((v) => ({ ...v, busqueda: texto })), ESPERA_BUSQUEDA_MS);
    return () => clearTimeout(t);
  }, [texto]);

  const elegir = (nuevo: string) => {
    setVendedor(nuevo);
    setEstado(nuevo ? 'cargando' : 'sin_elegir');
    setVista((v) => ({ ...v, filtro: 'todos', busqueda: '' }));
    setTexto('');
  };

  const bajarExcel = async () => {
    if (!vendedor) return alert('Elegí un vendedor primero.');
    if (!doc || estado !== 'lista') return alert('Sin data cargada.');
    try {
      await exportar(vendedor, doc, vista);
    } catch (e) {
      alert(`Error exportando: ${String(e)}`);
    }
  };

  const lista = estado === 'lista' && doc ? doc : null;
  // Las tarjetas del último vendedor quedan a la vista mientras carga otro, igual
  // que en la pantalla vieja: los estilos fuerzan `display` sobre #cartera-kpis.
  const tarjetas = useRef<{ counts: ContadoresCartera; activa: FiltroCartera } | null>(null);
  if (lista) tarjetas.current = { counts: lista.counts, activa: vista.filtro };
  const visibles = tarjetas.current;
  return (
    <>
      <div className="cartera-head">
        <div>
          <h2>Análisis de Cartera por Vendedor</h2>
          <div className="subt" id="cartera-subtitle">
            {doc
              ? `${doc.counts.total} clientes en cartera.`
              : 'Seleccioná un vendedor para ver su cartera.'}
          </div>
        </div>
        <button className="cartera-close" type="button" onClick={onCerrar} aria-label="Cerrar">
          ×
        </button>
      </div>

      <div className="cartera-toolbar">
        <label htmlFor="cartera-vendor-select">Vendedor</label>
        <select
          id="cartera-vendor-select"
          className="cartera-select"
          value={vendedor}
          disabled={esVendedor}
          onChange={(e) => elegir(e.target.value)}
        >
          <option value="">Elegir vendedor…</option>
          {opciones.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <span
          id="cartera-snapshot-info"
          className="cartera-snapshot"
          style={{ display: doc ? 'inline-flex' : 'none' }}
        >
          {doc && `Snapshot ${doc.snapshotDate}`}
        </span>
      </div>

      <div id="cartera-kpis" style={lista ? undefined : OCULTO}>
        {visibles &&
          TARJETAS.map((t) => (
            // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: igual que la pantalla vieja; los botones de abajo hacen lo mismo.
            <div
              key={t.filtro}
              className={`cartera-kpi${visibles.activa === t.filtro ? ' active' : ''}`}
              style={{ color: t.color }}
              onClick={() => setVista((v) => ({ ...v, filtro: t.filtro }))}
            >
              <div className="cartera-kpi-num">{cantidad(visibles.counts, t.filtro)}</div>
              <div className="cartera-kpi-label">{t.nombre}</div>
            </div>
          ))}
      </div>

      <div className="cartera-search-row">
        <div className="cartera-search-wrap">
          <input
            type="search"
            id="cartera-search"
            className="cartera-search"
            placeholder="Buscar cliente"
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
          />
        </div>
        <button
          id="cartera-export-btn"
          className="cartera-export-btn"
          type="button"
          onClick={bajarExcel}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          Exportar
        </button>
      </div>

      <div id="cartera-table-wrap" style={{ flex: 1, overflow: 'auto', padding: '0 22px' }}>
        <div id="cartera-loading" style={{ display: estado === 'cargando' ? 'block' : 'none' }}>
          Cargando cartera…
        </div>
        <div
          id="cartera-empty"
          style={{ display: estado === 'sin_elegir' || estado === 'sin_datos' ? 'block' : 'none' }}
        >
          {AVISO[estado === 'sin_datos' ? 'sin_datos' : 'sin_elegir']}
        </div>
        <table
          id="cartera-table"
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            display: lista ? 'table' : 'none',
          }}
        >
          {lista && (
            <>
              <thead>
                <tr>
                  {COLUMNAS.map(({ nombre, orden, alineado }) => (
                    // biome-ignore lint/a11y/useKeyWithClickEvents: igual que la pantalla vieja.
                    <th
                      key={nombre}
                      style={{ textAlign: alineado, cursor: orden ? 'pointer' : undefined }}
                      onClick={orden ? () => setVista((v) => ordenarPor(v, orden)) : undefined}
                    >
                      {nombre}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filasVisibles(lista.clientes, vista).map((c, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: hay clientes sin código y repetidos.
                  <Fila key={`${c.cardCode}-${i}`} c={c} />
                ))}
              </tbody>
            </>
          )}
        </table>
      </div>
    </>
  );
}

const fondo = (color: string) => (e: MouseEvent<HTMLTableRowElement>) => {
  e.currentTarget.style.background = color;
};
const NUMERO: CSSProperties = {
  padding: '6px 8px',
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
};

function Fila({ c }: { c: ClienteCartera }) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: igual que la pantalla vieja.
    <tr
      style={{ cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }}
      onMouseEnter={fondo('var(--bg-hover)')}
      onMouseLeave={fondo('')}
      onClick={() => window.openFichaCliente?.(c.clientId)}
    >
      <td style={{ padding: '6px 8px', fontWeight: 600 }}>{c.clientName || ''}</td>
      <td style={{ padding: '6px 8px', fontSize: 12, color: 'var(--text-muted)' }}>
        {`${c.provincia || ''}/${c.localidad || ''}`}
      </td>
      <td style={{ padding: '6px 8px', textAlign: 'center' }}>
        <span
          style={{
            padding: '2px 6px',
            borderRadius: 4,
            background: 'var(--bg-input)',
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          {labelForFichaField('cliTipo', c.cliTipo)}
        </span>
      </td>
      <Fecha fecha={c.ultimaVisitaPresencial} dias={c.diasSinVisitaPresencial} tope={30} />
      <Fecha fecha={c.ultimoContacto} dias={c.diasSinContacto} tope={null} />
      <Fecha fecha={c.ultimaCompra} dias={c.diasSinCompra} tope={90} />
      <td style={NUMERO}>{fmtMoney(c.facturado12M)}</td>
      <td style={{ ...NUMERO, color: c.deudaAbierta > 0 ? '#dc2626' : 'var(--text-muted)' }}>
        {fmtMoney(c.deudaAbierta)}
      </td>
    </tr>
  );
}

function Fecha(p: { fecha: string | null; dias: number | null; tope: number | null }) {
  const pasado = p.tope !== null && p.dias !== null && p.dias > p.tope;
  return (
    <td style={{ padding: '6px 8px', color: pasado ? '#dc2626' : 'var(--text-primary)' }}>
      {p.fecha ? (
        <>
          {diaMes(p.fecha)}
          <small style={{ color: 'var(--text-muted)', marginLeft: 4 }}>{`${p.dias}d`}</small>
        </>
      ) : (
        '—'
      )}
    </td>
  );
}
