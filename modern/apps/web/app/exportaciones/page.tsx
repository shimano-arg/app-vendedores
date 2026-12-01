import { getAuthToken } from '../../lib/auth-token';

/**
 * R18 §11 — Pantalla /exportaciones (Server Component).
 *
 * UI para generar CSV / XLSX de pedidos y stock.
 *
 * Reglas (R18 §11):
 *   - CSV **no sustituye automáticamente XLSX**: se preservan ambos formatos.
 *     Los pipelines downstream (BI / contabilidad) pueden depender del XLSX
 *     con sheets y formato específico; el default es CSV pero el XLSX sigue
 *     disponible como opción legacy-compatible.
 *
 * Diff legacy↔modern:
 *   - Legacy: botón `#btn-export-csv` disparaba `buildCsv()` client-side +
 *     download via blob URL.
 *   - Modern: form GET → endpoint API /exports/pedidos devuelve
 *     Content-Disposition attachment; el browser hace el download.
 *
 * Scoping: vendedor no-admin fuerza su propio vendorKey server-side
 * (R15 Bloque C §9).
 *
 * NO almacenar los exports en SW cache (R18 §14 "info comercial sensible").
 */

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';

export default async function ExportacionesPage() {
  const token = await getAuthToken();
  const hasToken = Boolean(token);

  return (
    <section style={{ padding: '1.5rem', maxWidth: 960, margin: '0 auto' }}>
      <header style={{ marginBottom: '1.5rem' }}>
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>Exportaciones</h1>
        <p style={{ fontSize: 13, color: '#6b7280', margin: '0.25rem 0 0' }}>
          Generá CSV (default) o XLSX (legacy-compatible). Los filtros scopean el
          contenido; vendedores solo ven sus propios registros.
        </p>
      </header>

      {!hasToken && (
        <div
          role="alert"
          style={{
            background: '#fef3c7',
            border: '1px solid #f59e0b',
            borderRadius: 6,
            padding: '0.75rem 1rem',
            marginBottom: '1rem',
            fontSize: 13,
          }}
        >
          No hay sesión activa. Iniciá sesión para generar exports.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1rem' }}>
        {/* ======== PEDIDOS ======== */}
        <article
          style={{
            background: 'white',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            padding: '1.25rem',
          }}
        >
          <h2 style={{ fontSize: 18, fontWeight: 600, margin: '0 0 0.75rem' }}>Pedidos</h2>
          <form method="get" action={`${API_BASE}/exports/pedidos`} target="_blank" rel="noreferrer">
            <div style={{ display: 'grid', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <label style={{ fontSize: 12, fontWeight: 500 }}>
                Formato:
                <select name="format" defaultValue="csv" style={{ marginLeft: 8, padding: '0.25rem' }}>
                  <option value="csv">CSV (default)</option>
                  <option value="xlsx">XLSX (legacy)</option>
                </select>
              </label>
              <label style={{ fontSize: 12 }}>
                Desde:
                <input type="date" name="from" style={{ marginLeft: 8, padding: '0.25rem' }} />
              </label>
              <label style={{ fontSize: 12 }}>
                Hasta:
                <input type="date" name="to" style={{ marginLeft: 8, padding: '0.25rem' }} />
              </label>
              <label style={{ fontSize: 12 }}>
                Estado:
                <select name="state" defaultValue="" style={{ marginLeft: 8, padding: '0.25rem' }}>
                  <option value="">(todos)</option>
                  <option value="pending">pending</option>
                  <option value="confirmed">confirmed</option>
                  <option value="backorder">backorder</option>
                  <option value="invoiced">invoiced</option>
                  <option value="cancelled">cancelled</option>
                </select>
              </label>
              <label style={{ fontSize: 12 }}>
                Vendedor (admin):
                <input
                  type="text"
                  name="vendedor"
                  placeholder="vendorKey (opcional)"
                  style={{ marginLeft: 8, padding: '0.25rem' }}
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={!hasToken}
              style={{
                padding: '0.5rem 1rem',
                background: hasToken ? '#111827' : '#9ca3af',
                color: 'white',
                border: 0,
                borderRadius: 4,
                fontWeight: 500,
                cursor: hasToken ? 'pointer' : 'not-allowed',
              }}
            >
              Descargar pedidos
            </button>
          </form>
        </article>

        {/* ======== STOCK ======== */}
        <article
          style={{
            background: 'white',
            border: '1px solid #e5e7eb',
            borderRadius: 8,
            padding: '1.25rem',
          }}
        >
          <h2 style={{ fontSize: 18, fontWeight: 600, margin: '0 0 0.75rem' }}>Stock</h2>
          <form method="get" action={`${API_BASE}/exports/stock`} target="_blank" rel="noreferrer">
            <div style={{ display: 'grid', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <label style={{ fontSize: 12, fontWeight: 500 }}>
                Formato:
                <select name="format" defaultValue="csv" style={{ marginLeft: 8, padding: '0.25rem' }}>
                  <option value="csv">CSV (default)</option>
                  <option value="xlsx">XLSX (legacy)</option>
                </select>
              </label>
              <label style={{ fontSize: 12 }}>
                Depósito:
                <select name="deposito" defaultValue="11" style={{ marginLeft: 8, padding: '0.25rem' }}>
                  <option value="11">11 (default)</option>
                  <option value="12">12 (tránsito reparto)</option>
                </select>
              </label>
            </div>
            <button
              type="submit"
              disabled={!hasToken}
              style={{
                padding: '0.5rem 1rem',
                background: hasToken ? '#111827' : '#9ca3af',
                color: 'white',
                border: 0,
                borderRadius: 4,
                fontWeight: 500,
                cursor: hasToken ? 'pointer' : 'not-allowed',
              }}
            >
              Descargar stock
            </button>
          </form>
        </article>
      </div>

      <footer
        style={{
          marginTop: '2rem',
          padding: '1rem',
          background: '#f9fafb',
          borderRadius: 6,
          fontSize: 12,
          color: '#6b7280',
        }}
      >
        <strong>Nota R18 §11:</strong> el formato CSV es el default por tamaño y
        compat con pipelines ML downstream. El XLSX se preserva para reportes
        de contabilidad / BI que lo requieren. Los números NO se abrevian
        (feedback Mariano: &ldquo;QuilGym nunca abreviar montos&rdquo;, regla propagada a
        app-vendedores).
      </footer>
    </section>
  );
}
