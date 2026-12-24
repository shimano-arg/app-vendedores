// Pedido de Mariano (2026-12-22): Pablo no podía cargar una factura en PDF al
// rendir un gasto. El comprobante ahora puede ser foto o PDF.
import { describe, expect, it } from 'vitest';
import {
  datosComprobante,
  esComprobantePdf,
  MAX_PDF_BYTES,
} from '../../src/pure/rendicion-comprobante.js';

describe('datosComprobante', () => {
  it('foto: tipo imagen con su extensión', () => {
    expect(datosComprobante('data:image/jpeg;base64,QUJD')).toEqual({
      tipo: 'imagen',
      mimeType: 'image/jpeg',
      ext: 'jpg',
      base64: 'QUJD',
    });
  });
  it('PDF: tipo pdf', () => {
    expect(datosComprobante('data:application/pdf;base64,JVBERi0=')).toEqual({
      tipo: 'pdf',
      mimeType: 'application/pdf',
      ext: 'pdf',
      base64: 'JVBERi0=',
    });
  });
  it('otros tipos o basura: null', () => {
    expect(datosComprobante('data:text/html;base64,PGg+')).toBeNull();
    expect(datosComprobante('https://x/y.pdf')).toBeNull();
    expect(datosComprobante(null)).toBeNull();
  });
});

describe('esComprobantePdf (rendición guardada)', () => {
  it('por el tipo guardado', () => {
    expect(esComprobantePdf({ fotoTicketTipo: 'pdf', fotoTicketUrl: 'https://a/b' })).toBe(true);
  });
  it('por la dirección del archivo en Storage', () => {
    const url =
      'https://firebasestorage.googleapis.com/v0/b/x/o/rendiciones%2Fu%2F1_ticket.pdf?alt=media&token=t';
    expect(esComprobantePdf({ fotoTicketUrl: url })).toBe(true);
  });
  it('foto común: no', () => {
    const url =
      'https://firebasestorage.googleapis.com/v0/b/x/o/rendiciones%2Fu%2F1_ticket.jpg?alt=media';
    expect(esComprobantePdf({ fotoTicketUrl: url })).toBe(false);
    expect(esComprobantePdf({})).toBe(false);
    expect(esComprobantePdf(null)).toBe(false);
  });
});

it('el tope del PDF entra en la regla de Storage (10 MB)', () => {
  expect(MAX_PDF_BYTES).toBeLessThan(10 * 1024 * 1024);
});
