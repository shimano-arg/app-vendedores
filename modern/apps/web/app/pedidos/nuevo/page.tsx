import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createPedidoAction } from '../actions';
import {
  Button,
  Card,
  Input,
  TextArea,
} from '../../../src/design-system';

/**
 * R24 P5.C — /pedidos/nuevo replicando visual legacy con design system.
 *
 * Form basico server-action-driven (progressive enhancement). El campo
 * `lineas_json` acepta el array JSON mientras no haya builder "use client"
 * con búsqueda SKU en real-time (queda en backlog para P5.C+1).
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
      <nav style={{ fontSize: 13, marginBottom: 12 }}>
        <Link href="/pedidos" style={{ color: '#49A2DA' }}>
          Pedidos
        </Link>
        <span style={{ color: '#86868b' }}> · </span>
        <span>Nuevo</span>
      </nav>

      <header style={{ marginBottom: 20 }}>
        <h1 data-testid="nuevo-pedido-heading" style={{ margin: 0, fontSize: 26, letterSpacing: '-0.022em' }}>
          Nuevo pedido
        </h1>
        <p style={{ margin: '4px 0 0', color: '#86868b', fontSize: 14 }}>
          Carga con validación server-side; las líneas van como JSON{' '}
          <code style={{ fontSize: 12 }}>{'[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'}</code>.
        </p>
      </header>

      {sp.flash ? (
        <Card
          data-testid="nuevo-pedido-flash-err"
          style={{ background: '#fde5e4', borderColor: '#9b1a13', color: '#9b1a13', marginBottom: 16 }}
          padded={false}
        >
          <div style={{ padding: 12 }}>
            ⊗ Error: {sp.flash}
            {sp.flash_code ? ` (${sp.flash_code})` : ''}
          </div>
        </Card>
      ) : null}

      <Card data-testid="nuevo-pedido-card">
        <form action={submit} style={{ display: 'grid', gap: 16 }}>
          <Input
            name="vendedorId"
            label="Vendedor ID"
            required
            minLength={1}
            maxLength={64}
            placeholder="vendedor-123"
            data-testid="input-vendedorId"
          />
          <Input
            name="clienteId"
            label="Cliente ID"
            required
            minLength={1}
            maxLength={64}
            placeholder="cliente-123"
            data-testid="input-clienteId"
          />
          <TextArea
            name="lineas_json"
            label="Líneas (JSON array)"
            required
            rows={6}
            defaultValue='[{"sku":"SKU-001","cantidad":1,"precioUnitario":100}]'
            hint="SKU alfanumérico 3-32 chars. Precio en ARS sin separadores."
            data-testid="input-lineas"
            style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
          />
          <TextArea
            name="notas"
            label="Notas (opcional)"
            rows={2}
            maxLength={1024}
            data-testid="input-notas"
          />
          <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
            <Button type="submit" variant="primary" size="md" data-testid="btn-crear-pedido">
              Crear pedido
            </Button>
            <Link href="/pedidos" style={{ textDecoration: 'none' }}>
              <Button type="button" variant="secondary" size="md" data-testid="btn-cancelar-nuevo">
                Cancelar
              </Button>
            </Link>
          </div>
        </form>
      </Card>
    </section>
  );
}
