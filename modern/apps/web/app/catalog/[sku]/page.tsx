import Link from 'next/link';
import { ProductoSchema, type Producto } from '@shimano/shared';
import { fetchApi } from '../../../lib/api-client';

/**
 * /catalog/:sku -- detalle. Igual que /catalog pero por item.
 */

async function getToken(): Promise<string | null> {
  const { cookies } = await import('next/headers');
  const store = await cookies();
  return store.get('shim_dev_token')?.value ?? null;
}

export const dynamic = 'force-dynamic';

export default async function CatalogDetailPage({
  params,
}: {
  readonly params: Promise<{ sku: string }>;
}) {
  const { sku } = await params;
  const token = await getToken();
  const res = await fetchApi<unknown>(`/catalog/${encodeURIComponent(sku)}`, { token });

  if (!res.ok) {
    if (res.error.status === 401) {
      return (
        <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
          <h1>Catalogo / {sku}</h1>
          <p role="alert">Requiere login (401). Volver a <Link href="/catalog">/catalog</Link>.</p>
        </section>
      );
    }
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <h1>Catalogo / {sku}</h1>
        <p role="alert">
          Error {res.error.status}: {res.error.code ?? res.error.error}
        </p>
        <Link href="/catalog">Volver</Link>
      </section>
    );
  }

  const parsed = ProductoSchema.safeParse(res.data);
  if (!parsed.success) {
    return (
      <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
        <p role="alert">Payload invalido.</p>
      </section>
    );
  }
  const p: Producto = parsed.data;

  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <p><Link href="/catalog">&larr; Catalogo</Link></p>
      <h1>{p.nombre}</h1>
      <dl>
        <dt>SKU</dt>
        <dd><code>{p.sku}</code></dd>
        <dt>Marca</dt>
        <dd>{p.marca ?? '(sin marca)'}</dd>
        <dt>Familia</dt>
        <dd>{p.familia ?? '-'} / {p.subfamilia ?? '-'}</dd>
        <dt>Precio lista</dt>
        <dd>{p.moneda} {p.precioLista.toLocaleString('es-AR')}</dd>
        <dt>Activo</dt>
        <dd>{p.activo ? 'si' : 'no'}</dd>
      </dl>
    </section>
  );
}
