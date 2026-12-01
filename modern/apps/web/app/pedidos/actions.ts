'use server';

import { revalidatePath } from 'next/cache';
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
