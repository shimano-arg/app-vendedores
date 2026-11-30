import { notFound } from 'next/navigation';
import { VendedorSchema, type Vendedor } from '@shimano/shared';

/**
 * Server Component: fetch del vendedor via API Hono.
 * - Runtime Node (no edge) para permitir fetch a red interna Docker.
 * - Revalidacion por default (no cache) para datos operativos.
 * - Validacion runtime con Zod del shared package.
 *
 * Reemplaza patrones viejos de index.html donde se leia directamente
 * de Firestore con onSnapshot desde el cliente.
 */

async function getVendedor(id: string): Promise<Vendedor | null> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';

  try {
    const res = await fetch(`${apiBase}/vendedor/${encodeURIComponent(id)}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`API respondio ${res.status}`);
    }

    const json = await res.json();
    const parsed = VendedorSchema.safeParse(json);
    if (!parsed.success) {
      console.error('[vendedor/[id]] payload invalido', parsed.error.flatten());
      return null;
    }
    return parsed.data;
  } catch (err) {
    console.error('[vendedor/[id]] fetch fallido', err);
    return null;
  }
}

export default async function VendedorPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  const vendedor = await getVendedor(id);

  if (!vendedor) {
    notFound();
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <a href="/">volver</a>
      <h1>{vendedor.nombre}</h1>
      <dl>
        <dt>ID</dt>
        <dd><code>{vendedor.id}</code></dd>
        <dt>Email</dt>
        <dd>{vendedor.email ?? '(sin email)'}</dd>
        <dt>Zona</dt>
        <dd>{vendedor.zona ?? '(sin zona)'}</dd>
        <dt>Activo</dt>
        <dd>{vendedor.activo ? 'si' : 'no'}</dd>
      </dl>
    </section>
  );
}
