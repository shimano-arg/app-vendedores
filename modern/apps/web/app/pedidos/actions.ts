'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { PedidoCreateSchema } from '@shimano/shared';
import type { Pedido } from '@shimano/shared';
import { mutateApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';

/**
 * R17 Frente B — Server Actions para /pedidos.
 *
 * Reglas respetadas:
 *  - Validacion Zod pre-submit con PedidoCreateSchema de @shimano/shared.
 *  - El token Bearer sale de la cookie HttpOnly (sv_token).
 *  - Error handling tipado: devolvemos ActionResult con code para que la
 *    pagina muestre el toast/alert adecuado.
 *  - R17 §6 — NO MOCKS: siempre llamamos al API real (Hono).
 *
 * El contrato de respuesta es ActionResult<T>:
 *   { ok: true, data: T } | { ok: false, error: string, code?: string }
 *
 * Las paginas leen el flash desde search params si corresponde, pero
 * siempre devolvemos el result para que forms client-side (useActionState)
 * tambien lo consuman en el futuro sin refactor.
 */

export type ActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: string; readonly code?: string; readonly fieldErrors?: Record<string, readonly string[]> };

/**
 * Crea un pedido desde FormData. Las lineas se serializan como JSON en
 * el campo `lineas_json` para que el form basico (sin JS client) pueda
 * enviarlas en un solo input hidden.
 */
export async function createPedidoAction(_prev: unknown, formData: FormData): Promise<ActionResult<Pedido>> {
  const vendedorId = (formData.get('vendedorId') ?? '').toString();
  const clienteId = (formData.get('clienteId') ?? '').toString();
  const notas = (formData.get('notas') ?? '').toString();
  const lineasJson = (formData.get('lineas_json') ?? '[]').toString();

  let lineas: unknown;
  try {
    lineas = JSON.parse(lineasJson);
  } catch {
    return { ok: false, error: 'invalid_lineas_json', code: 'parse_error' };
  }

  const parsed = PedidoCreateSchema.safeParse({
    vendedorId,
    clienteId,
    lineas,
    notas: notas.length > 0 ? notas : undefined,
  });

  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || '_';
      if (!fieldErrors[key]) fieldErrors[key] = [];
      fieldErrors[key].push(issue.message);
    }
    return { ok: false, error: 'validation_failed', code: 'zod_error', fieldErrors };
  }

  const token = await getAuthToken();
  const result = await mutateApi<Pedido>('/tx/pedidos', {
    method: 'POST',
    body: parsed.data,
    token,
  });

  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }

  revalidatePath('/pedidos');
  return { ok: true, data: result.data };
}

export async function confirmPedidoAction(pedidoId: string): Promise<ActionResult<Pedido>> {
  if (!pedidoId || pedidoId.length < 1 || pedidoId.length > 64) {
    return { ok: false, error: 'invalid_pedido_id', code: 'validation' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<Pedido>(`/tx/pedidos/${encodeURIComponent(pedidoId)}/confirm`, {
    method: 'POST',
    body: {},
    token,
  });
  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }
  revalidatePath('/pedidos');
  revalidatePath(`/pedidos/${pedidoId}`);
  return { ok: true, data: result.data };
}

export async function cancelPedidoAction(pedidoId: string): Promise<ActionResult<Pedido>> {
  if (!pedidoId || pedidoId.length < 1 || pedidoId.length > 64) {
    return { ok: false, error: 'invalid_pedido_id', code: 'validation' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<Pedido>(`/tx/pedidos/${encodeURIComponent(pedidoId)}`, {
    method: 'DELETE',
    token,
  });
  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }
  revalidatePath('/pedidos');
  revalidatePath(`/pedidos/${pedidoId}`);
  return { ok: true, data: result.data };
}

// ================================================================
// R18 §11 — Edición líneas (solo state=draft/pending).
// ================================================================

const LineInputZ = {
  parse(v: unknown): { sku: string; cantidad: number; precioUnitario: number } | { error: string } {
    if (!v || typeof v !== 'object') return { error: 'invalid_input' };
    const o = v as Record<string, unknown>;
    const sku = typeof o.sku === 'string' ? o.sku.trim() : '';
    const cantidadNum = typeof o.cantidad === 'number' ? o.cantidad : Number(o.cantidad);
    const precioNum = typeof o.precioUnitario === 'number' ? o.precioUnitario : Number(o.precioUnitario);
    if (sku.length < 3 || sku.length > 32) return { error: 'sku_invalid' };
    if (!Number.isFinite(cantidadNum) || cantidadNum <= 0 || !Number.isInteger(cantidadNum)) {
      return { error: 'cantidad_invalid' };
    }
    if (!Number.isFinite(precioNum) || precioNum < 0) return { error: 'precio_invalid' };
    return { sku, cantidad: cantidadNum, precioUnitario: precioNum };
  },
};

async function _addLine(formData: FormData): Promise<ActionResult<Pedido>> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const parsed = LineInputZ.parse({
    sku: (formData.get('sku') ?? '').toString(),
    cantidad: (formData.get('cantidad') ?? '').toString(),
    precioUnitario: (formData.get('precioUnitario') ?? '').toString(),
  });
  if ('error' in parsed) return { ok: false, error: parsed.error, code: 'validation' };

  const token = await getAuthToken();
  const result = await mutateApi<Pedido>(
    `/tx/pedidos/${encodeURIComponent(pedidoId)}/lines`,
    { method: 'POST', body: parsed, token },
  );
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath(`/pedidos/${pedidoId}/editar`);
  return { ok: true, data: result.data };
}

async function _updateLine(formData: FormData): Promise<ActionResult<Pedido>> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const lineId = (formData.get('lineId') ?? '').toString();
  const cantidadRaw = (formData.get('cantidad') ?? '').toString();
  const precioRaw = (formData.get('precioUnitario') ?? '').toString();

  if (!pedidoId || !lineId) return { ok: false, error: 'invalid_ids', code: 'validation' };

  const patch: { cantidad?: number; precioUnitario?: number } = {};
  if (cantidadRaw.length > 0) {
    const n = Number(cantidadRaw);
    if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
      return { ok: false, error: 'cantidad_invalid', code: 'validation' };
    }
    patch.cantidad = n;
  }
  if (precioRaw.length > 0) {
    const n = Number(precioRaw);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'precio_invalid', code: 'validation' };
    patch.precioUnitario = n;
  }
  if (patch.cantidad === undefined && patch.precioUnitario === undefined) {
    return { ok: false, error: 'at_least_one_field', code: 'validation' };
  }

  const token = await getAuthToken();
  const result = await mutateApi<Pedido>(
    `/tx/pedidos/${encodeURIComponent(pedidoId)}/lines/${encodeURIComponent(lineId)}`,
    { method: 'PATCH', body: patch, token },
  );
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath(`/pedidos/${pedidoId}/editar`);
  return { ok: true, data: result.data };
}

async function _deleteLine(formData: FormData): Promise<ActionResult<Pedido>> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const lineId = (formData.get('lineId') ?? '').toString();
  if (!pedidoId || !lineId) return { ok: false, error: 'invalid_ids', code: 'validation' };

  const token = await getAuthToken();
  const result = await mutateApi<Pedido>(
    `/tx/pedidos/${encodeURIComponent(pedidoId)}/lines/${encodeURIComponent(lineId)}`,
    { method: 'DELETE', token },
  );
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath(`/pedidos/${pedidoId}/editar`);
  return { ok: true, data: result.data };
}

// ================================================================
// R18 §11 — Form-compatible wrappers (redirigen con flash en query).
// Los forms HTML <form action={}> esperan (FormData) => Promise<void>.
// ================================================================

function flashRedirect(pedidoId: string, result: ActionResult<unknown>): never {
  const base = `/pedidos/${encodeURIComponent(pedidoId)}/editar`;
  if (result.ok) {
    redirect(`${base}?flash=ok`);
  }
  const code = result.code ?? 'unknown';
  redirect(`${base}?flash=err&flash_code=${encodeURIComponent(code)}`);
}

export async function addLineAction(formData: FormData): Promise<void> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const result = await _addLine(formData);
  flashRedirect(pedidoId, result);
}

export async function updateLineAction(formData: FormData): Promise<void> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const result = await _updateLine(formData);
  flashRedirect(pedidoId, result);
}

export async function deleteLineAction(formData: FormData): Promise<void> {
  const pedidoId = (formData.get('pedidoId') ?? '').toString();
  const result = await _deleteLine(formData);
  flashRedirect(pedidoId, result);
}
