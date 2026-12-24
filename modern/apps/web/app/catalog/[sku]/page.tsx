import { permanentRedirect } from 'next/navigation';

/**
 * R18 §11 — /catalog/[sku] → /productos/[sku] (dedup).
 *
 * Preserva links entrantes como `/catalog/ABC-123`. El 308 permanent
 * garantiza que los crawlers actualicen el URL canónico.
 */
export default async function CatalogSkuRedirectPage({
  params,
}: {
  readonly params: Promise<{ readonly sku: string }>;
}): Promise<never> {
  const { sku } = await params;
  permanentRedirect(`/productos/${encodeURIComponent(sku)}`);
}
