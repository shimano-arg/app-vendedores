/**
 * Interruptor que se puede prender para todos (`true`) o para algunos usuarios
 * (lista de uid). Cualquier otro valor es apagado.
 */
export function prendidoPara(valor: unknown, uid: string | null | undefined): boolean {
  if (valor === true) return true;
  return Array.isArray(valor) && Boolean(uid) && valor.includes(uid);
}
