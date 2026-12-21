// @ts-check
// Etapa 0 del plan de normalización de BigQuery: controles estáticos sobre la
// DDL nueva de cada vista. El control con datos se corre aparte (gates/).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const nueva = (/** @type {string} */ vista) =>
  readFileSync(new URL(`../../bigquery/etapa0/nueva/${vista}.sql`, import.meta.url), 'utf8');
const respaldo = (/** @type {string} */ vista) =>
  readFileSync(new URL(`../../bigquery/etapa0/respaldo/${vista}.sql`, import.meta.url), 'utf8');

/** Nombres de columna de la SELECT final (lo que va después del último FROM latest). */
const columnasFinales = (/** @type {string} */ sql) =>
  [...sql.matchAll(/\bAS\s+([a-z_0-9]+)\s*,?\s*$/gim)].map((m) => m[1]);

describe('error 2: client_applications_view no revive altas borradas', () => {
  const sql = nueva('client_applications_view');

  it('el ROW_NUMBER se calcula sin filtrar DELETE antes', () => {
    const cte = sql.slice(sql.indexOf('ROW_NUMBER'), sql.indexOf(')\nSELECT'));
    expect(cte).not.toMatch(/operation\s*(!=|<>|NOT\s+IN)/i);
  });

  it('el DELETE se descarta después de quedarse con la última versión', () => {
    expect(sql).toMatch(/rn\s*=\s*1\s+AND\s+operation\s*!=\s*'DELETE'/);
  });

  it('mantiene las mismas columnas que producción', () => {
    expect(columnasFinales(sql)).toEqual(columnasFinales(respaldo('client_applications_view')));
  });
});
