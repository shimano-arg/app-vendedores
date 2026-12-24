'use server';

import { revalidatePath } from 'next/cache';
import { WaitlistCreateSchema, WaitlistMaterializeSchema } from '@shimano/shared';
import { mutateApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { ActionResult } from '../pedidos/actions';

/**
 * R17 Frente B — Server Actions para /lista-de-espera.
 *
 * I3 inviolable (regla v974 2026-09-17):
 *   - Waitlist NO reserva stock. Es una pre-carga.
 *   - Solo state='ASIG' + confirmed reservan stock. Las waitlists viven
 *     en otra tabla y no impactan el disponible.
 *   - Al materializar, se crea un pedido con source='waitlist'. Las
 *     lineas quedan como pending/backorder segun stock al confirmar.
 */

export interface WaitlistCreated {
  readonly id: string;
  readonly vendedorId: string;
  readonly clienteId: string;
}

export async function createWaitlistAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult<WaitlistCreated>> {
  const vendedorId = (formData.get('vendedorId') ?? '').toString();
  const clienteId = (formData.get('clienteId') ?? '').toString();
  const notas = (formData.get('notas') ?? '').toString();
  const itemsJson = (formData.get('items_json') ?? '[]').toString();

  let items: unknown;
  try {
    items = JSON.parse(itemsJson);
  } catch {
    return { ok: false, error: 'invalid_items_json', code: 'parse_error' };
  }

  const parsed = WaitlistCreateSchema.safeParse({
    vendedorId,
    clienteId,
    items,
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
  const result = await mutateApi<WaitlistCreated>('/tx/waitlists', {
    method: 'POST',
    body: parsed.data,
    token,
  });

  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }

  revalidatePath('/lista-de-espera');
  return { ok: true, data: result.data };
}

export interface MaterializeResponse {
  readonly pedido: { readonly id: string };
  readonly waitlistId: string;
}

export async function materializeWaitlistAction(
  waitlistId: string,
): Promise<ActionResult<MaterializeResponse>> {
  const parsed = WaitlistMaterializeSchema.safeParse({ waitlistId });
  if (!parsed.success) {
    return { ok: false, error: 'invalid_waitlist_id', code: 'validation' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<MaterializeResponse>('/tx/waitlists/materialize', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }
  revalidatePath('/lista-de-espera');
  revalidatePath('/pedidos');
  return { ok: true, data: result.data };
}
