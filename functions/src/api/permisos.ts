/** Lo que la API necesita de `roles/{uid}`. */
export interface Rol {
  role?: unknown;
  vendor?: unknown;
}

const VEN_TODO = ['admin', 'gerente', 'interno'];

/** Espejo de `match /cartera_vendor/{vendorKey}` en firestore.rules. Cambian juntos. */
export function puedeVerCartera(rol: Rol | null, vendedor: string): boolean {
  if (!rol) return false;
  if (veTodasLasCarteras(rol)) return true;
  return rol.role === 'vendedor' && rol.vendor === vendedor;
}

export function veTodasLasCarteras(rol: Rol | null): boolean {
  return typeof rol?.role === 'string' && VEN_TODO.includes(rol.role);
}
