// Comprobante de un gasto de rendición: foto (como siempre) o factura en PDF.
// Pedido de Mariano (2026-12-22): Pablo no podía cargar una factura PDF.

/** Tope del PDF: por debajo de los 10 MB que acepta la regla de Storage. */
export const MAX_PDF_BYTES = 8 * 1024 * 1024;

const RE_DATA = /^data:(image\/(\w+)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/i;

/**
 * Separa un `data:` de comprobante en sus partes. Solo foto o PDF.
 * @param {unknown} dataUrl
 * @returns {{tipo:'imagen'|'pdf', mimeType:string, ext:string, base64:string}|null}
 */
export function datosComprobante(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = RE_DATA.exec(dataUrl);
  if (!m) return null;
  const mimeType = m[1].toLowerCase();
  if (mimeType === 'application/pdf') {
    return { tipo: 'pdf', mimeType, ext: 'pdf', base64: m[3] };
  }
  const ext = m[2].toLowerCase().replace('jpeg', 'jpg');
  return { tipo: 'imagen', mimeType, ext, base64: m[3] };
}

/**
 * ¿La rendición guardada tiene una factura PDF (y no una foto)?
 * Mira el tipo guardado y, para las viejas, el nombre del archivo en Storage.
 * @param {any} r
 * @returns {boolean}
 */
export function esComprobantePdf(r) {
  if (!r || typeof r !== 'object') return false;
  if (r.fotoTicketTipo === 'pdf') return true;
  const url = typeof r.fotoTicketUrl === 'string' ? r.fotoTicketUrl : '';
  return /_ticket\.pdf(\?|$)/i.test(url);
}
