'use server';

import { revalidatePath } from 'next/cache';
import { AsigAssignSchema, AsigReleaseSchema } from '@shimano/shared';
import type { AsigRecord } from '@shimano/shared';
import { mutateApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { ActionResult } from '../pedidos/actions';

/**
 * R17 Frente B — Server Actions para /stock-asignado.
 *
 * - assignAsigAction: POST /tx/asig/assign (admin-only server-side).
 * - releaseAsigAction: POST /tx/asig/release (admin-only server-side).
 *
 * Preserva FIFO virtual: el backend (asig.repository) asigna por el SKU
 * disponible y marca las columnas qtyAsignada / qtyEntregada; no hay
 * logica en el frontend que decida el consumption order.
 */

export async function assignAsigAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult<AsigRecord>> {
  const payload = {
    pedidoId: (formData.get('pedidoId') ?? '').toString(),
    pedidoLineaId: (formData.get('pedidoLineaId') ?? '').toString(),
    sku: (formData.get('sku') ?? '').toString().toUpperCase(),
    deposito: ((formData.get('deposito') ?? '11').toString()) || '11',
    qty: Number(formData.get('qty') ?? 0),
  };

  const parsed = AsigAssignSchema.safeParse(payload);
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
  const result = await mutateApi<AsigRecord>('/tx/asig/assign', {
    method: 'POST',
    body: parsed.data,
    token,
  });

  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }
  revalidatePath('/stock-asignado');
  revalidatePath(`/pedidos/${payload.pedidoId}`);
  return { ok: true, data: result.data };
}

export async function releaseAsigAction(asigId: string): Promise<ActionResult<{ ok: true }>> {
  const parsed = AsigReleaseSchema.safeParse({ asigId });
  if (!parsed.success) {
    return { ok: false, error: 'invalid_asig_id', code: 'validation' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<{ ok: true }>('/tx/asig/release', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) {
    return { ok: false, error: result.error.error, code: result.error.code };
  }
  revalidatePath('/stock-asignado');
  return { ok: true, data: { ok: true } };
}
