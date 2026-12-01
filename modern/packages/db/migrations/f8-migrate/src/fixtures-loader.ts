/**
 * Loader de fixtures JSON para F8 en modo --source=fixtures.
 * NO toca Firestore. Lee desde modern/packages/db/migrations/f8-migrate/fixtures/.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export type FixtureName =
  | 'productos'
  | 'clientes'
  | 'vendedores'
  | 'pedidos'
  | 'stock_snapshots'
  | 'client_buyer_stats'
  | 'forecast_runs'
  | 'forecast_config'
  | 'targets'
  | 'target_altas'
  | 'visits'
  | 'tasks'
  | 'notifications';

export async function loadFixture<T>(name: FixtureName): Promise<T[]> {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = resolve(here, '..', 'fixtures', `${name}.json`);
  const raw = await readFile(path, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`fixture ${name} no es un array`);
  }
  return parsed as T[];
}
