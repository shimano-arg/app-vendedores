import { notFound } from 'next/navigation';
import { ClienteSchema, type Cliente } from '@shimano/shared';

async function getCliente(id: string): Promise<Cliente | null> {
  const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:8787';
  try {
    const res = await fetch(`${apiBase}/clientes/${encodeURIComponent(id)}`, {
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) return null;
    const json = await res.json();
    const parsed = ClienteSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export default async function ClienteDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  const cliente = await getCliente(id);
  if (!cliente) notFound();

  return (
    <section style={{ padding: '2rem', maxWidth: 720, margin: '0 auto' }}>
      <a href="/clientes">volver</a>
      <h1>{cliente.razonSocial}</h1>
      <dl>
        <dt>ID interno</dt>
        <dd>
          <code>{cliente.id}</code>
        </dd>
        <dt>CardCode SAP</dt>
        <dd>{cliente.cardCode ?? '(pre-SAP)'}</dd>
        <dt>CUIT</dt>
        <dd>{cliente.cuit ?? '(sin CUIT)'}</dd>
        <dt>Provincia</dt>
        <dd>{cliente.provincia ?? '(sin provincia)'}</dd>
        <dt>Localidad</dt>
        <dd>{cliente.localidad ?? '(sin localidad)'}</dd>
        <dt>Vendedor</dt>
        <dd>
          {cliente.vendedorId ? (
            <a href={`/vendedor/${cliente.vendedorId}`}>
              <code>{cliente.vendedorId}</code>
            </a>
          ) : (
            '(sin vendedor)'
          )}
        </dd>
      </dl>
    </section>
  );
}
