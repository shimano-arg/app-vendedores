import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leer = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const html = leer('index.html');
const css = leer('styles/mobile.css');
const rendiciones = leer('src/domains/rendiciones.js');
const notificaciones = leer('src/domains/notificaciones.js');

describe('crear pedido desde stock asignado: un paso por vez', () => {
  it('la regla de los pasos no se confunde con flex-direction', () => {
    // [style*="flex"] también coincide con flex-direction y mostraba los dos pasos.
    expect(html).not.toMatch(/#cpst-step-(clientes|preview)\[style\*="flex"\]/);
    expect(html).toContain(
      '#cpst-step-clientes:not([style*="display:none"],[style*="display: none"])'
    );
    expect(html).toContain(
      '#cpst-step-preview:not([style*="display:none"],[style*="display: none"])'
    );
  });
});

describe('textos de rendiciones y notificaciones', () => {
  it('no se escapa &middot; dentro de un texto que pasa por escapeHtml', () => {
    expect(rendiciones).not.toMatch(/\|\| '-'\) \+ ' &middot; '/);
    expect(notificaciones).not.toMatch(/escapeHtml\(\(n\.localidad \|\| ''\) \+ ' &middot; '/);
  });

  it('cada uso de la ventana compartida pone su propio título', () => {
    expect(rendiciones).toContain("titulo.textContent = 'Detalle de rendición'");
    expect(notificaciones).toContain("titulo.textContent = 'Solicitud de alta de cliente'");
  });
});

describe('mobile.css, etapas 4 y 5', () => {
  const capa = css.slice(css.indexOf('===== 11.'), css.indexOf('@keyframes m-sube'));

  it('todas las declaraciones llevan !important: sin eso gana el estilo anterior', () => {
    const sinPrioridad = [...capa.matchAll(/\{([^{}]*)\}/g)]
      .flatMap((m) => m[1].split(/;(?![^(]*\))/))
      .map((d) => d.trim())
      .filter((d) => d && !d.endsWith('!important'));
    expect(sinPrioridad).toEqual([]);
  });

  it('las tablas convertidas en tarjetas nombran cada dato', () => {
    for (const t of [
      'Última visita',
      'Facturado 12 meses',
      'Deuda',
      'Dirección exacta',
      'Asignar',
      'Disponible',
      'Total del mes',
    ]) {
      expect(capa).toContain(`content: '${t}'`);
    }
  });
});
