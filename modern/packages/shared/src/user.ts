import { z } from 'zod';

/**
 * R14 §10 Bloque A — Usuario.
 *
 * Equivalente conceptual a Firestore /roles/{uid} del app-vendedores
 * legacy. Roles normalizados al whitelist del middleware JWT:
 *   admin | vendedor | reader | vde
 *
 * Legacy roles "viewer", "interno", "gerente" se mapean en el ETL
 * (fuera de este scaffold) a 'admin'/'reader' segun corresponda.
 *
 * Invariantes comerciales:
 *   1. role admin/reader => vendorKey null.
 *   2. role vendedor/vde => vendorKey no-null.
 *   3. Si active=false la restriccion (1)(2) se relaja (para historia
 *      post-baja).
 *   4. email format RFC-ish; opcional porque hay cuentas sinteticas de
 *      pruebas / usuarios proxy (vease VDE sin email propio).
 *
 * NOTA: NO exponemos passwordHash / passwordSalt / totpSecret aun si
 * existen en legacy — el modern usa Firebase Auth / JWT como fuente de
 * verdad y el storage de credenciales queda en el proveedor de Auth.
 */
export const UserRoleEnum = z.enum(['admin', 'vendedor', 'reader', 'vde']);
export type UserRole = z.infer<typeof UserRoleEnum>;

export const UserSchema = z
  .object({
    uid: z.string().min(1).max(128),
    email: z.string().email().nullable(),
    displayName: z.string().min(1).max(128).nullable(),
    role: UserRoleEnum,
    vendorKey: z.string().min(1).max(64).nullable(),
    active: z.boolean(),
    lastLoginAt: z.string().datetime().nullable(),
  })
  .superRefine((data, ctx) => {
    if (!data.active) return;
    const needsVendor = data.role === 'vendedor' || data.role === 'vde';
    if (needsVendor && data.vendorKey === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vendorKey'],
        message: `role=${data.role} activo requiere vendorKey`,
      });
    }
    if (!needsVendor && data.vendorKey !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['vendorKey'],
        message: `role=${data.role} no debe tener vendorKey`,
      });
    }
  });

export type User = z.infer<typeof UserSchema>;

/**
 * Query parameters para GET /usuarios.
 *
 * Acepta `active` como string ('true'|'false') ingresado por URL o
 * directamente como boolean (cuando el schema re-parsea el output
 * del zValidator).
 */
export const UserQuerySchema = z.object({
  q: z.string().min(1).max(128).optional(),
  role: UserRoleEnum.optional(),
  vendorKey: z.string().min(1).max(64).optional(),
  active: z
    .union([z.literal('true'), z.literal('false'), z.boolean()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (typeof v === 'boolean') return v;
      return v === 'true';
    }),
  limit: z.coerce.number().int().positive().max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type UserQuery = z.infer<typeof UserQuerySchema>;

/**
 * Respuesta paginada.
 */
export const UserListResponseSchema = z.object({
  data: z.array(UserSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type UserListResponse = z.infer<typeof UserListResponseSchema>;

/**
 * Payload para POST /usuarios (crear).
 * uid es obligatorio (proviene de Firebase Auth). lastLoginAt no se
 * setea en create.
 *
 * Mantiene el mismo superRefine que UserSchema (admin/reader sin
 * vendorKey, vendedor/vde con vendorKey si active).
 */
const _UserCreateBase = z.object({
  uid: z.string().min(1).max(128),
  email: z.string().email().nullable(),
  displayName: z.string().min(1).max(128).nullable(),
  role: UserRoleEnum,
  vendorKey: z.string().min(1).max(64).nullable(),
  active: z.boolean(),
});
export const UserCreateSchema = _UserCreateBase.superRefine((data, ctx) => {
  if (!data.active) return;
  const needsVendor = data.role === 'vendedor' || data.role === 'vde';
  if (needsVendor && data.vendorKey === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['vendorKey'],
      message: `role=${data.role} activo requiere vendorKey`,
    });
  }
  if (!needsVendor && data.vendorKey !== null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['vendorKey'],
      message: `role=${data.role} no debe tener vendorKey`,
    });
  }
});
export type UserCreate = z.infer<typeof UserCreateSchema>;

/**
 * Payload para PUT /usuarios/:uid (actualizar).
 * uid va en el path, no en el body. active + displayName + email +
 * role + vendorKey editables. lastLoginAt lo setea el sistema.
 */
export const UserUpdateSchema = z.object({
  email: z.string().email().nullable().optional(),
  displayName: z.string().min(1).max(128).nullable().optional(),
  role: UserRoleEnum.optional(),
  vendorKey: z.string().min(1).max(64).nullable().optional(),
  active: z.boolean().optional(),
});
export type UserUpdate = z.infer<typeof UserUpdateSchema>;
