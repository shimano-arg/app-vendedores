/**
 * R17 Frente E — Pagina /offline.
 *
 * Fallback de navegacion cuando el service worker no puede alcanzar la red.
 * No muestra NI datos de negocio NI permite escrituras offline (R17 §9).
 */
export const dynamic = 'force-static';

export default function OfflinePage() {
  return (
    <section
      style={{ padding: '2rem', maxWidth: 560, margin: '3rem auto', textAlign: 'center' }}
    >
      <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Sin conexion</h1>
      <p style={{ color: '#666', margin: '0.75rem 0' }}>
        Esta app requiere conexion para cargar pedidos, stock y clientes.
        Reintenta cuando tengas red; no se permiten ediciones offline.
      </p>
    </section>
  );
}
