import { notFound } from 'next/navigation';
import { ProductoSchema, type Producto } from '@shimano/shared';

async function getProducto(sku: string): Promise<Producto | null> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  try {
    const res = await fetch(`${apiBase}/productos/${encodeURIComponent(sku)}`, {
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const json = await res.json();
    const parsed = ProductoSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export default async function ProductoDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly sku: string }>;
}) {
  const { sku } = await params;
  const producto = await getProducto(sku);
  if (!producto) notFound();

  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <a href="/productos">volver al catalogo</a>
      <h1>{producto.nombre}</h1>
      <dl>
        <dt>SKU</dt>
        <dd>
          <code>{producto.sku}</code>
        </dd>
        <dt>Marca</dt>
        <dd>{producto.marca ?? '(sin marca)'}</dd>
        <dt>Familia</dt>
        <dd>
          {producto.familia ?? '(sin familia)'}
          {producto.subfamilia ? ` / ${producto.subfamilia}` : ''}
        </dd>
        <dt>Precio lista</dt>
        <dd>
          {producto.moneda} {producto.precioLista.toLocaleString('es-AR')}
        </dd>
        <dt>Estado</dt>
        <dd>{producto.activo ? 'activo' : 'discontinuado'}</dd>
      </dl>
    </section>
  );
}
