import { redirect } from 'next/navigation';
import { createPedidoAction } from '../actions';
import { Alert } from '../../components/Feedback';

/**
 * R17 Frente B — Pantalla /pedidos/nuevo (crear pedido).
 *
 * Server Component con form basico (no "use client"). El submit dispara
 * el server action createPedidoAction, que valida con PedidoCreateSchema
 * y llama al endpoint POST /tx/pedidos del API Hono.
 *
 * Las lineas se cargan como filas dinamicas via input hidden JSON: para
 * el scaffold inicial, se aceptan hasta 10 lineas con campos sku /
 * cantidad / precio. En un bloque posterior se puede migrar a un form
 * dinamico "use client" con useFieldArray; aqui preservamos
 * progressive-enhancement (funciona sin JS).
 *
 * En caso de error, redirige al /pedidos/nuevo con flash= en search params.
 * En caso de exito, redirige a /pedidos?flash=created&flash_pedido=<id>.
 */

interface SearchParams {
  readonly flash?: string;
  readonly flash_code?: string;
}

export default async function NuevoPedidoPage({
  searchParams,
}: {
  readonly searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};

  async function submit(formData: FormData): Promise<void> {
    'use server';
    const result = await createPedidoAction(null, formData);
    if (!result.ok) {
      const code = encodeURIComponent(result.code ?? result.error);
      redirect(`/pedidos/nuevo?flash=${encodeURIComponent(result.error)}&flash_code=${code}`);
    }
    redirect(`/pedidos?flash=created&flash_pedido=${encodeURIComponent(result.data.id)}`);
  }

  return (
    <section style={{ padding: '2rem', maxWidth: 820, margin: '0 auto' }}>
      <h1>Nuevo pedido</h1>
      <p style={{ color: '#555' }}>
        Carga de pedido con lineas. Las lineas van como JSON en el campo oculto.
        {'Formato: ['}
        <code>
          {'{"sku":"SKU-001","cantidad":1,"precioUnitario":100}'}
        </code>
        {'].'}
      </p>

      {sp.flash ? (
        <Alert variant="error">
          Error: {sp.flash}
          {sp.flash_code ? ` (${sp.flash_code})` : ''}
        </Alert>
      ) : null}

      <form action={submit} style={{ display: 'grid', gap: '0.75rem', marginTop: '1rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Vendedor ID
          <input
            name="vendedorId"
            type="text"
            required
            minLength={1}
            maxLength={64}
            placeholder="vendedor-123"
            style={{ padding: '0.5rem' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Cliente ID
          <input
            name="clienteId"
            type="text"
            required
            minLength={1}
            maxLength={64}
            placeholder="cliente-123"
            style={{ padding: '0.5rem' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Lineas (JSON array)
          <textarea
            name="lineas_json"
            required
            rows={6}
            placeholder='[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'
            style={{ padding: '0.5rem', fontFamily: 'monospace', fontSize: 12 }}
            defaultValue='[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Notas (opcional)
          <textarea name="notas" rows={2} maxLength={1024} style={{ padding: '0.5rem' }} />
        </label>
        <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
          <button
            type="submit"
            style={{
              padding: '0.6rem 1.25rem',
              background: '#1a7f37',
              color: '#fff',
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            Crear pedido
          </button>
          <a href="/pedidos" style={{ alignSelf: 'center', color: '#555' }}>
            Cancelar
          </a>
        </div>
      </form>
    </section>
  );
}
