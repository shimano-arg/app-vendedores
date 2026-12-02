'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { mutateApi } from '../../lib/api-client';
import { getAuthToken } from '../../lib/auth-token';

/**
 * R24 P5.E — Server Action para marcar notificaciones como leidas.
 *
 * POST /notifications/:id/read (endpoint existente, R20 Frente C §11).
 * Idempotente (200 aun si ya estaba leida). Admin/reader pueden marcar
 * cualquiera; vendor/vde solo las propias (gate en el API).
 *
 * Firma `(formData: FormData) => Promise<void>` compatible con
 * `<form action={fn}>` sin useActionState.
 */
export async function markNotificationReadAction(
  formData: FormData,
): Promise<void> {
  const id = (formData.get('id') ?? '').toString().trim();
  const filtersState = (formData.get('state') ?? '').toString();
  const filtersChannel = (formData.get('channel') ?? '').toString();
  const filtersUnread = (formData.get('unread') ?? '').toString();

  if (!id) {
    redirect('/notifications?flash=error&flash_code=missing_id');
  }

  const token = await getAuthToken();
  const result = await mutateApi<unknown>(
    `/notifications/${encodeURIComponent(id)}/read`,
    { method: 'POST', token },
  );

  const redirectQs = new URLSearchParams();
  if (filtersState) redirectQs.set('state', filtersState);
  if (filtersChannel) redirectQs.set('channel', filtersChannel);
  if (filtersUnread) redirectQs.set('unread', filtersUnread);

  if (!result.ok) {
    const code = result.error.code ?? result.error.error ?? 'api_error';
    redirectQs.set('flash', 'error');
    redirectQs.set('flash_code', code);
    redirect(`/notifications?${redirectQs.toString()}`);
  }

  revalidatePath('/notifications');
  redirectQs.set('flash', 'leida');
  redirect(`/notifications?${redirectQs.toString()}`);
}
