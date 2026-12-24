import { z } from 'zod';
import { UserRoleEnum } from './user.js';

/**
 * R14 §10 Bloque A — Permiso.
 *
 * Catalogo cerrado de combinaciones (resource, action, role) que
 * autorizan una operacion. vendor_scoped indica que el permiso
 * aplica solo sobre recursos del vendedor del caller (vendorKey).
 *
 * Fuente de verdad: tabla `permissions` sembrada por la migracion
 * 004_users.sql. El middleware requireRole() usa el role claim del
 * JWT; esta tabla documenta el grid para la UI (nav, botones) y
 * para auditoria.
 */
export const ResourceEnum = z.enum([
  'catalog',
  'productos',
  'clientes',
  'vendedores',
  'usuarios',
  'permisos',
  'pedidos',
]);
export type Resource = z.infer<typeof ResourceEnum>;

export const ActionEnum = z.enum(['read', 'create', 'update', 'delete']);
export type Action = z.infer<typeof ActionEnum>;

export const PermissionSchema = z.object({
  id: z.string().min(1),
  resource: ResourceEnum,
  action: ActionEnum,
  role: UserRoleEnum,
  vendorScoped: z.boolean(),
});
export type Permission = z.infer<typeof PermissionSchema>;

/**
 * Query params para GET /permisos.
 * Filtros opcionales: por rol, por recurso, por accion.
 */
export const PermissionQuerySchema = z.object({
  role: UserRoleEnum.optional(),
  resource: ResourceEnum.optional(),
  action: ActionEnum.optional(),
  limit: z.coerce.number().int().positive().max(200).default(100),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type PermissionQuery = z.infer<typeof PermissionQuerySchema>;

export const PermissionListResponseSchema = z.object({
  data: z.array(PermissionSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type PermissionListResponse = z.infer<typeof PermissionListResponseSchema>;

/**
 * Helper: resuelve si un role tiene (resource, action) permitido
 * dado un catalogo de permisos. Pensado para usarse server-side y
 * tambien del lado del front para esconder navegacion.
 */
export function roleHasPermission(
  permissions: readonly Permission[],
  role: z.infer<typeof UserRoleEnum>,
  resource: Resource,
  action: Action,
): boolean {
  return permissions.some(
    (p) => p.role === role && p.resource === resource && p.action === action,
  );
}

/**
 * Helper: lista los recursos "visibles" para un rol (tiene al menos
 * action='read'). Util para filtrar los NAV_ITEMS en el front.
 */
export function resourcesVisibleToRole(
  permissions: readonly Permission[],
  role: z.infer<typeof UserRoleEnum>,
): readonly Resource[] {
  const set = new Set<Resource>();
  for (const p of permissions) {
    if (p.role === role && p.action === 'read') set.add(p.resource);
  }
  return [...set].sort();
}
