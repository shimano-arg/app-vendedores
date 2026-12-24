'use server';

import { revalidatePath } from 'next/cache';
import {
  RepartoCreateSchema,
  RepartoAddItemSchema,
  RepartoMarkDeliveredSchema,
} from '@shimano/shared';
import { mutateApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';
import type { ActionResult } from '../pedidos/actions';

/**
 * R17 Frente B — Server Actions para /reparto.
 *
 * Admin-only (el backend lo valida). I4: consume ASIG, NO vende.
 * El "invoiced" sigue pasando por el flujo SAP legacy, no desde aqui.
 *
 * Operaciones expuestas:
 *   - createRepartoAction    → POST /tx/repartos
 *   - addItemRepartoAction   → POST /tx/repartos/items
 *   - markDeliveredAction    → POST /tx/repartos/items/mark-delivered
 */

export interface RepartoRecord {
  readonly id: string;
  readonly ruta: string;
  readonly fechaSalida: string;
}

export async function createRepartoAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult<RepartoRecord>> {
  const payload = {
    ruta: (formData.get('ruta') ?? '').toString(),
    choferId: (formData.get('choferId') ?? '').toString() || undefined,
    fechaSalida: (formData.get('fechaSalida') ?? '').toString(),
  };
  const parsed = RepartoCreateSchema.safeParse(payload);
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
  const result = await mutateApi<RepartoRecord>('/tx/repartos', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath('/reparto');
  return { ok: true, data: result.data };
}

export async function addItemRepartoAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const payload = {
    repartoId: (formData.get('repartoId') ?? '').toString(),
    stockAsignadoId: (formData.get('stockAsignadoId') ?? '').toString(),
    qtyAEntregar: Number(formData.get('qtyAEntregar') ?? 0),
  };
  const parsed = RepartoAddItemSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: 'validation_failed', code: 'zod_error' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<{ id: string }>('/tx/repartos/items', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath(`/reparto?id=${payload.repartoId}`);
  return { ok: true, data: result.data };
}

export async function markDeliveredAction(
  _prev: unknown,
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const payload = {
    repartoItemId: (formData.get('repartoItemId') ?? '').toString(),
    qtyEntregada: Number(formData.get('qtyEntregada') ?? 0),
  };
  const parsed = RepartoMarkDeliveredSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: 'validation_failed', code: 'zod_error' };
  }
  const token = await getAuthToken();
  const result = await mutateApi<{ id: string }>('/tx/repartos/items/mark-delivered', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) return { ok: false, error: result.error.error, code: result.error.code };
  revalidatePath('/reparto');
  return { ok: true, data: result.data };
}
