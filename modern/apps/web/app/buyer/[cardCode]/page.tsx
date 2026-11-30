import { fetchApi } from '../../../lib/api-client';
import type { BuyerStats } from '@shimano/shared';

/**
 * R15 §9 Bloque C (1) — Detalle /buyer/[cardCode].
 */
export default async function BuyerDetailPage({
  params,
}: {
  params: Promise<{ cardCode: string }>;
}) {
  const { cardCode } = await params;
  const result = await fetchApi<BuyerStats>(`/buyer/${encodeURIComponent(cardCode)}`);
  if (!result.ok) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Buyer · {cardCode}</h1>
        <p role="alert" style={{ color: '#a00' }}>
          No se pudo cargar ({result.error.error}
          {result.error.status > 0 ? ` · HTTP ${result.error.status}` : ''}).
        </p>
      </section>
    );
  }
  const data = result.data;
  const fmtArs = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 });

  return (
    <section style={{ padding: '2rem', maxWidth: 960, margin: '0 auto' }}>
      <h1>Buyer · {data.cardCode}</h1>
      <p>
        <strong>{data.cardName ?? '—'}</strong> · {data.provincia ?? '—'} / {data.localidad ?? '—'}
      </p>
      {data.windows.map((w) => (
        <section key={w.windowMonths} style={{ marginTop: '1.5rem' }}>
          <h2>Ventana {w.windowMonths}m</h2>
          <ul>
            <li>Monto total (neto): $ {fmtArs(w.montoTotal)}</li>
            <li>Facturas: {w.facturasCount}</li>
            <li>Monto promedio: $ {fmtArs(w.montoPromedio)}</li>
            <li>Primera compra: {w.primeraCompra ?? '—'}</li>
            <li>Ultima compra: {w.ultimaCompra ?? '—'}</li>
            <li>Dias desde ultima: {w.diasDesdeUltima ?? '—'}</li>
            <li>Facturas / mes: {w.facturasPorMes}</li>
            <li>Frecuencia (dias): {w.frecuenciaDias ?? '—'}</li>
          </ul>
          {w.topSkus.length > 0 ? (
            <>
              <h3>Top SKUs</h3>
              <ol>
                {w.topSkus.slice(0, 10).map((s) => (
                  <li key={s.sku}>
                    {s.sku} · {s.nombre} · $ {fmtArs(s.monto)} ({s.pctMonto}%)
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </section>
      ))}
    </section>
  );
}
