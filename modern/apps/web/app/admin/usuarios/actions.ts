'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  UserCreateSchema,
  UserUpdateSchema,
  type UserRole,
} from '@shimano/shared';
import { mutateApi } from '../../../lib/api-client';
import { getAuthToken } from '../../../lib/auth-token';

/**
 * R24 P1.A-i (2026-12-02) — Server Actions para /admin/usuarios.
 *
 * Firma: `(formData: FormData) => Promise<void>` — compatible con
 * `<form action={fn}>` nativo (sin useActionState). El flujo:
 *   1. Zod valida el payload server-side.
 *   2. mutateApi al endpoint Hono con token Bearer (sv_token).
 *   3. On success: revalidatePath + redirect con flash=ok|creado|actualizado.
 *   4. On error: redirect al form con ?flash=error&flash_code=<code>.
 *
 * El API es la fuente de verdad del RBAC (requireRole(['admin'])). Si
 * la cookie no es admin, mutateApi recibe 403 y propagamos via flash.
 */

type RawRole = UserRole | string | null;

function parseVendorKey(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const v = raw.trim();
  return v === '' ? null : v;
}

function parseOptionalString(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const v = raw.trim();
  return v === '' ? null : v;
}

function roleAsEnum(raw: RawRole): UserRole | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (raw === 'admin' || raw === 'vendedor' || raw === 'reader' || raw === 'vde') {
    return raw;
  }
  return undefined;
}

/**
 * POST /usuarios — crea usuario.
 */
export async function createUsuarioAction(formData: FormData): Promise<void> {
  const uid = (formData.get('uid') ?? '').toString().trim();
  const email = parseOptionalString((formData.get('email') ?? '').toString());
  const displayName = parseOptionalString(
    (formData.get('displayName') ?? '').toString(),
  );
  const roleRaw = (formData.get('role') ?? '').toString();
  const vendorKey = parseVendorKey((formData.get('vendorKey') ?? '').toString());
  const activeRaw = (formData.get('active') ?? '').toString();
  const active = activeRaw === 'true' || activeRaw === 'on' || activeRaw === '1';

  const role = roleAsEnum(roleRaw);
  if (!role) {
    redirect('/admin/usuarios/nuevo?flash=error&flash_code=invalid_role');
  }

  const parsed = UserCreateSchema.safeParse({
    uid,
    email,
    displayName,
    role,
    vendorKey,
    active,
  });
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const code = firstIssue?.path.join('.') || 'validation_failed';
    redirect(
      `/admin/usuarios/nuevo?flash=error&flash_code=${encodeURIComponent(`zod_${code}`)}`,
    );
  }

  const token = await getAuthToken();
  const result = await mutateApi<unknown>('/usuarios', {
    method: 'POST',
    body: parsed.data,
    token,
  });
  if (!result.ok) {
    const code = result.error.code ?? result.error.error ?? 'api_error';
    redirect(
      `/admin/usuarios/nuevo?flash=error&flash_code=${encodeURIComponent(code)}`,
    );
  }

  revalidatePath('/admin/usuarios');
  revalidatePath('/usuarios');
  redirect(`/usuarios/${encodeURIComponent(parsed.data.uid)}?flash=creado`);
}

/**
 * PUT /usuarios/:uid — edita rol / vendorKey / activo / etc.
 */
export async function updateUsuarioAction(formData: FormData): Promise<void> {
  const uid = (formData.get('uid') ?? '').toString().trim();
  if (!uid || uid.length > 128) {
    redirect('/admin/usuarios?flash=error&flash_code=invalid_uid');
  }

  const patch: Record<string, unknown> = {};

  if (formData.has('email')) {
    patch.email = parseOptionalString((formData.get('email') ?? '').toString());
  }
  if (formData.has('displayName')) {
    patch.displayName = parseOptionalString(
      (formData.get('displayName') ?? '').toString(),
    );
  }
  if (formData.has('role')) {
    const r = roleAsEnum((formData.get('role') ?? '').toString());
    if (!r) {
      redirect(
        `/admin/usuarios/${encodeURIComponent(uid)}/editar?flash=error&flash_code=invalid_role`,
      );
    }
    patch.role = r;
  }
  if (formData.has('vendorKey')) {
    patch.vendorKey = parseVendorKey(
      (formData.get('vendorKey') ?? '').toString(),
    );
  }
  if (formData.has('active')) {
    const v = (formData.get('active') ?? '').toString();
    patch.active = v === 'true' || v === 'on' || v === '1';
  }

  const parsed = UserUpdateSchema.safeParse(patch);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const code = firstIssue?.path.join('.') || 'validation_failed';
    redirect(
      `/admin/usuarios/${encodeURIComponent(uid)}/editar?flash=error&flash_code=${encodeURIComponent(`zod_${code}`)}`,
    );
  }

  const token = await getAuthToken();
  const result = await mutateApi<unknown>(
    `/usuarios/${encodeURIComponent(uid)}`,
    { method: 'PUT', body: parsed.data, token },
  );
  if (!result.ok) {
    const code = result.error.code ?? result.error.error ?? 'api_error';
    redirect(
      `/admin/usuarios/${encodeURIComponent(uid)}/editar?flash=error&flash_code=${encodeURIComponent(code)}`,
    );
  }

  revalidatePath('/admin/usuarios');
  revalidatePath('/usuarios');
  revalidatePath(`/usuarios/${uid}`);
  redirect(`/usuarios/${encodeURIComponent(uid)}?flash=actualizado`);
}

/**
 * DELETE /usuarios/:uid — soft delete (active=false + deleted_at).
 */
export async function deactivateUsuarioAction(
  formData: FormData,
): Promise<void> {
  const uid = (formData.get('uid') ?? '').toString().trim();
  if (!uid || uid.length > 128) {
    redirect('/admin/usuarios?flash=error&flash_code=invalid_uid');
  }
  const token = await getAuthToken();
  const result = await mutateApi<unknown>(
    `/usuarios/${encodeURIComponent(uid)}`,
    { method: 'DELETE', token },
  );
  if (!result.ok) {
    const code = result.error.code ?? result.error.error ?? 'api_error';
    redirect(
      `/admin/usuarios/${encodeURIComponent(uid)}/editar?flash=error&flash_code=${encodeURIComponent(code)}`,
    );
  }
  revalidatePath('/admin/usuarios');
  revalidatePath('/usuarios');
  revalidatePath(`/usuarios/${uid}`);
  redirect(`/admin/usuarios?flash=desactivado&uid=${encodeURIComponent(uid)}`);
}
