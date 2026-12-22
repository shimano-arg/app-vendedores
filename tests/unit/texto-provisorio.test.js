// Decisión de Mariano (2026-12-22): en pantalla se dice "PROVISORIO", no "LEAD".
// Solo textos visibles: comentarios, nombres internos y datos guardados siguen igual.
// Excepción: "Lead inactivo en SAP" es el nombre de un estado dentro de SAP.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

/** Quita los bloques entre `abre` y `cierra` recorriendo el texto (sin regex). */
function sinBloques(s, abre, cierra) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const a = s.indexOf(abre, i);
    if (a < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, a);
    const c = s.indexOf(cierra, a + abre.length);
    if (c < 0) break;
    i = c + cierra.length;
  }
  return out;
}

function sinComentarios(s) {
  return sinBloques(sinBloques(s, '<!--', '-->'), '/*', '*/').replace(
    /(^|[^:'"\\])\/\/.*$/gm,
    '$1'
  );
}

describe('la palabra LEAD no aparece en pantalla', () => {
  it('ningún texto visible dice LEAD, LEADS o Leads', () => {
    const restos = sinComentarios(INDEX)
      .split('\n')
      .filter((l) => /\b(LEAD|LEADS|Leads)\b|\bLEAD\(s\)/.test(l))
      .map((l) => l.trim().slice(0, 120));
    expect(restos).toEqual([]);
  });
  it('se usa PROVISORIO en la etiqueta, el contador y los avisos', () => {
    expect(INDEX).toMatch(/>PROVISORIO<\/span>/);
    expect(INDEX).toMatch(/<div class="lbl">Provisorios<\/div>/);
    expect(INDEX).toContain('Este cliente es un PROVISORIO');
    expect(INDEX).toContain('Vincular PROVISORIO');
    expect(INDEX).not.toMatch(/PROVISORIO provisorio/i);
  });
  it('el estado de SAP conserva su nombre', () => {
    expect(INDEX).toContain('marcado como Lead inactivo en SAP');
  });
});
