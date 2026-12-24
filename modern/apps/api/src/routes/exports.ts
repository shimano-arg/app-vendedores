import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import {
  ExportPedidosQuerySchema,
  ExportStockQuerySchema,
  buildExportFilename,
  contentTypeFor,
} from '@shimano/shared';
import { requireAuth, type AuthVariables } from '../middleware/auth.js';
import { createExportsRepository } from '../repositories/exports.repository.js';
import { _repos as _txRepos } from './transaccional.js';

/**
 * R15 Bloque C §9 — Exportaciones routes.
 *
 * Endpoints:
 *   GET /exports/pedidos?format=csv|xlsx&from=&to=&vendedor=&state=
 *   GET /exports/stock?format=csv|xlsx&deposito=
 *
 * Requieren auth. Scope por rol:
 *   - admin: ve todo (puede filtrar por vendedor).
 *   - vendedor/vde: fuerza su propio vendorKey.
 *
 * Response:
 *   - Content-Type: text/csv (csv) o application/vnd.openxmlformats... (xlsx).
 *   - Content-Disposition: attachment; filename="pedidos_{slug}_{YYYYMMDD}.csv".
 *   - X-Row-Count: cantidad de filas (header no incluye).
 *   - Body: el CSV completo o el stub XLSX.
 */

const exportsRepo = createExportsRepository({
  pedidosTxRepo: _txRepos.pedidosTxRepo,
  stockRepo: _txRepos.stockRepo,
});

export const _exportsRepo = exportsRepo;

export const exportsRoute = new Hono<{ Variables: AuthVariables }>();

exportsRoute.use('/exports/*', requireAuth);

exportsRoute.get(
  '/exports/pedidos',
  zValidator('query', ExportPedidosQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const auth = c.get('auth');
    const result = await exportsRepo.pedidosExport({
      query,
      byVendorKey: auth.vendorKey,
      isAdmin: auth.role === 'admin',
    });
    const filename = buildExportFilename({
      entity: 'pedidos',
      vendedor: query.vendedor ?? (auth.role === 'admin' ? null : auth.vendorKey),
      format: query.format,
    });
    // R20 §11: XLSX es Buffer binario (OpenXML ZIP); CSV es string UTF-8.
    // No decodear el Buffer: romperia el ZIP.
    const body =
      typeof result.body === 'string'
        ? result.body
        : // Buffer -> Uint8Array view para Response (binario intacto).
          new Uint8Array(result.body.buffer, result.body.byteOffset, result.body.byteLength);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentTypeFor(query.format),
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Row-Count': String(result.rowCount),
        'X-Byte-Length': String(result.byteLength),
      },
    });
  },
);

exportsRoute.get(
  '/exports/stock',
  zValidator('query', ExportStockQuerySchema),
  async (c) => {
    const query = c.req.valid('query');
    const result = await exportsRepo.stockExport({ query });
    const filename = buildExportFilename({
      entity: 'stock',
      vendedor: null,
      format: query.format,
    });
    // R20 §11: XLSX es Buffer binario (OpenXML ZIP); CSV es string UTF-8.
    // No decodear el Buffer: romperia el ZIP.
    const body =
      typeof result.body === 'string'
        ? result.body
        : // Buffer -> Uint8Array view para Response (binario intacto).
          new Uint8Array(result.body.buffer, result.body.byteOffset, result.body.byteLength);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentTypeFor(query.format),
        'Content-Disposition': `attachment; filename="${filename}"`,
        'X-Row-Count': String(result.rowCount),
        'X-Byte-Length': String(result.byteLength),
      },
    });
  },
);
