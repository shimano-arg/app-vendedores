import { Hono } from 'hono';
import {
  requireAuth,
  requireRole,
  type AuthVariables,
} from '../middleware/auth.js';
import { createRepartoImportRepository } from '../repositories/reparto-import.repository.js';

/**
 * R18 Frente C §10.5 — POST /tx/repartos/import
 *
 * Acepta:
 *   - Content-Type: text/csv  (body raw CSV)
 *   - Content-Type: multipart/form-data; boundary=...
 *       field `file` como CSV.
 *
 * Seguridad:
 *   - requireAuth + rol 'admin' O 'reparto'.
 *   - Rechaza >1MB (defensa DoS).
 *   - Content-Type whitelist.
 *   - Rechaza if no headers, no rows, duplicados, invalid cantidad, etc.
 *   - Atomico: todo o nada. En este scope devolvemos summary; persistencia
 *     real requiere Frente A migration depositos + flows adicionales.
 */

const MAX_BODY_BYTES = 1_000_000; // 1 MB

export const repartoImportRoute = new Hono<{ Variables: AuthVariables }>();

repartoImportRoute.use('/tx/repartos/import', requireAuth);

async function readMultipart(body: FormData): Promise<string | null> {
  const file = body.get('file');
  if (!file || typeof file === 'string') return null;
  // File is a Blob/File. Read text.
  const text = await file.text();
  return text;
}

// 'reparto' no es un rol en UserRole hoy. En futuro agregar al enum y
// extender aqui. Por ahora admin-only; VDE/vendedor -> 403.
repartoImportRoute.post(
  '/tx/repartos/import',
  requireRole(['admin']),
  async (c) => {
    const ct = (c.req.header('content-type') ?? '').toLowerCase();
    const cl = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(cl) && cl > MAX_BODY_BYTES) {
      return c.json({ error: 'payload_too_large', maxBytes: MAX_BODY_BYTES }, 413);
    }
    let csv: string | null = null;
    try {
      if (ct.startsWith('text/csv') || ct.startsWith('text/plain')) {
        csv = await c.req.text();
      } else if (ct.startsWith('multipart/form-data')) {
        const form = await c.req.formData();
        csv = await readMultipart(form);
      } else {
        return c.json(
          { error: 'unsupported_content_type', got: ct, accepted: ['text/csv', 'multipart/form-data'] },
          415,
        );
      }
    } catch {
      return c.json({ error: 'body_parse_failed' }, 400);
    }
    if (!csv || csv.trim().length === 0) {
      return c.json({ error: 'empty_body' }, 400);
    }
    if (csv.length > MAX_BODY_BYTES) {
      return c.json({ error: 'payload_too_large', maxBytes: MAX_BODY_BYTES }, 413);
    }

    const repo = createRepartoImportRepository({
      // En R18 scope (fixture-mode default), no bloqueamos por existencia
      // de SKU/destino a nivel DB. Tests que quieren ese behavior
      // inyectan skuExists/depositoExists via DI.
    });
    const result = await repo.importFromCsv(csv);
    const status = result.errors.length > 0 ? 400 : 200;
    return c.json(result, status);
  },
);
