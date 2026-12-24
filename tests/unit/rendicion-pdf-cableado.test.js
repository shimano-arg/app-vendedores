// La factura PDF tiene que poder elegirse, subirse y verse en todo el camino.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('index.html', 'utf8');
const js = readFileSync('src/domains/rendiciones.js', 'utf8');
const reglas = readFileSync('storage.rules', 'utf8');
const exportar = readFileSync('src/domains/exports-core.js', 'utf8');

describe('factura PDF al rendir un gasto', () => {
  it('el botón de elegir archivo acepta PDF (index.html y redibujo)', () => {
    for (const src of [html, js]) {
      const conCamara = [
        ...src.matchAll(/accept="([^"]*)" capture="environment"[^>]*onRendFotoTicket/g),
      ];
      expect(conCamara.length).toBe(1);
      const elegir = [
        ...src.matchAll(
          /accept="([^"]*)" style="display:none" onchange="onRendFotoTicket\(this\)"/g
        ),
      ].map((m) => m[1]);
      expect(elegir.length).toBe(1);
      expect(elegir[0]).toContain('application/pdf');
    }
  });
  it('el PDF no pasa por la compresión de fotos y se guarda su tipo', () => {
    expect(js).toMatch(/application\/pdf/);
    expect(js).toContain('fotoTicketTipo:');
    expect(js).toContain('MAX_PDF_BYTES');
  });
  it('al elegir un PDF se lee solo, igual que una foto', () => {
    const a = js.indexOf('window.onRendFotoTicket = ');
    const pdf = js.slice(js.indexOf('if (esPdf) {', a), js.indexOf("rdGastoFotoNombre = '';", a));
    expect(pdf).toContain('runRendGastoOcr(false)');
    expect(js).not.toContain('solo funciona con fotos');
    const b = js.indexOf('async function extractTicketDataWithGemini(');
    expect(js.slice(b, js.indexOf('\n}\n', b))).toContain('datosComprobante(dataUrl)');
  });
  it('la subida acepta PDF', () => {
    const a = js.indexOf('async function uploadRendicionFotoToStorage(');
    const cuerpo = js.slice(a, js.indexOf('\n}\n', a));
    expect(cuerpo).toContain('datosComprobante(');
  });
  it('Storage acepta PDF en rendiciones, nada más que eso de nuevo', () => {
    const a = reglas.indexOf('match /rendiciones/{ownerUid}');
    const bloque = reglas.slice(a, reglas.indexOf('\n    }', a));
    expect(bloque).toContain("request.resource.contentType.matches('image/.*|application/pdf')");
    expect(bloque).toContain('request.resource.size < 10 * 1024 * 1024');
  });
  it('el aprobador ve un enlace al PDF y el Excel no intenta pegarlo como imagen', () => {
    expect(js).toContain('esComprobantePdf(r)');
    expect(exportar).toContain('esComprobantePdf(r)');
  });
});
