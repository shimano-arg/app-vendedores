// @ts-check
/**
 * Depósito NUR: pide la planilla a Google Sheets, solo lectura.
 *
 * La función toma por un rato la identidad de una cuenta que no tiene ningún
 * permiso en el proyecto: NUR comparte la planilla con esa cuenta y nada más.
 * Primero pide los encabezados y después solo las columnas necesarias, así
 * CUIT, razón social y domicilio nunca salen de la planilla.
 */
import {
  filasDesdeGrilla,
  juntarFilas,
  leerRemito,
  ubicarColumnas,
} from './deposito-nur-planilla-core.js';

export const MAX_FILAS = 20000;
const ESPERA_MS = 30000;
const PERMISO = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const TOKEN_PROPIO =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

/** @type {Array<{clave: 'seguimiento' | 'entregas', hoja: string}>} */
const HOJAS = [
  { clave: 'seguimiento', hoja: 'Seguimiento' },
  { clave: 'entregas', hoja: 'Datos Entregas' },
];

/** @typedef {{fetch: (url: string, init?: RequestInit) => Promise<Response>, planillaId: string, cuenta: string}} LecturaDeps */

/** 0 → A, 26 → AA. @param {number} i @returns {string} */
export function letra(i) {
  return i < 26
    ? String.fromCharCode(65 + i)
    : letra(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26));
}

/** @param {LecturaDeps} deps @returns {Promise<string>} */
async function tokenDeLectura({ fetch, cuenta }) {
  const propio = await fetch(TOKEN_PROPIO, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(ESPERA_MS),
  });
  if (!propio.ok) throw new Error(`credencial de la función: ${propio.status}`);
  const { access_token } = /** @type {any} */ (await propio.json());
  const r = await fetch(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(cuenta)}:generateAccessToken`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: [PERMISO], lifetime: '600s' }),
      signal: AbortSignal.timeout(ESPERA_MS),
    }
  );
  if (!r.ok) throw new Error(`cuenta de lectura: ${r.status}`);
  return /** @type {any} */ (await r.json()).accessToken;
}

/** @type {Record<number, string>} */
const ERRORES = {
  400: 'falta una hoja en la planilla o cambió de nombre',
  403: 'sin permiso para leer la planilla',
  404: 'no se encontró la planilla',
};

/**
 * @param {LecturaDeps} deps
 * @param {string} token
 * @param {string[]} rangos
 * @param {'ROWS' | 'COLUMNS'} orden
 * @returns {Promise<unknown[][][]>} valores de cada rango, en el orden pedido
 */
async function pedirRangos({ fetch, planillaId }, token, rangos, orden) {
  const q = new URLSearchParams({
    majorDimension: orden,
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'SERIAL_NUMBER',
  });
  for (const r of rangos) q.append('ranges', r);
  const r = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(planillaId)}/values:batchGet?${q}`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(ESPERA_MS) }
  );
  if (!r.ok) throw new Error(ERRORES[r.status] || `Google respondió ${r.status}`);
  const { valueRanges } = /** @type {any} */ (await r.json());
  if (!Array.isArray(valueRanges) || valueRanges.length !== rangos.length) {
    throw new Error('Google devolvió una respuesta incompleta');
  }
  return valueRanges.map((v) => v.values || []);
}

/**
 * @param {LecturaDeps} deps
 * @returns {Promise<ReturnType<typeof juntarFilas>>}
 */
export async function leerPlanilla(deps) {
  const token = await tokenDeLectura(deps);
  const encabezados = await pedirRangos(
    deps,
    token,
    HOJAS.map(({ hoja }) => `'${hoja}'!1:2`),
    'ROWS'
  );
  const hojas = HOJAS.map(({ clave, hoja }, i) => {
    const u = ubicarColumnas(clave, encabezados[i]);
    if (!u.ok) throw new Error(`${hoja}: falta ${u.faltan.map((f) => `"${f}"`).join(', ')}`);
    return { hoja, primeraFila: u.primeraFila, columnas: Object.entries(u.columnas) };
  });
  // Una fila de más: si viene, la planilla pasó el tope.
  const rangos = hojas.flatMap(({ hoja, primeraFila, columnas }) =>
    columnas.map(
      ([, i]) => `'${hoja}'!${letra(i)}${primeraFila}:${letra(i)}${primeraFila + MAX_FILAS}`
    )
  );
  const datos = (await pedirRangos(deps, token, rangos, 'COLUMNS')).map((v) => v[0] || []);
  const [seguimiento, entregas] = hojas.map(({ hoja, columnas }) => {
    const propias = datos.splice(0, columnas.length);
    const largo = Math.max(...propias.map((c) => c.length));
    if (largo > MAX_FILAS) throw new Error(`${hoja}: demasiadas filas`);
    const grilla = Array.from({ length: largo }, (_, f) => propias.map((c) => c[f]));
    const indices = Object.fromEntries(columnas.map(([campo], i) => [campo, i]));
    return filasDesdeGrilla({ primeraFila: 1, columnas: indices }, grilla);
  });
  // Sin esta hoja, todo lo que ya salió volvería a figurar en el depósito.
  if (!entregas.some((f) => leerRemito(f.remito))) {
    throw new Error('Datos Entregas: vino sin remitos');
  }
  const r = juntarFilas(seguimiento, entregas);
  const desde = hojas[0].primeraFila;
  return { ...r, avisos: r.avisos.map((a) => ({ ...a, fila: a.fila + desde })) };
}
