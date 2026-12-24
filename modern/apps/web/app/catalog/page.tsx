import { permanentRedirect } from 'next/navigation';

/**
 * R18 §11 — /catalog → /productos (dedup).
 *
 * Preserva links entrantes mediante redirect 308 (permanent).
 *
 * Nota: también declarado en `next.config.mjs` como redirect server-side
 * (middleware-level) para ahorrar un render RSC extra. Esta ruta actúa
 * como fallback si el config no está cargado (edge cases dev).
 */
export default function CatalogRedirectPage(): never {
  permanentRedirect('/productos');
}
