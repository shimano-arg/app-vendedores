// Una sola letra en toda la app: se define en styles/tipografia.css.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leer = (f) => readFileSync(f, 'utf8');
const css = leer('styles/tipografia.css');
const archivos = [
  'index.html',
  'alta-cliente.html',
  'politica-privacidad.html',
  ...execSync('git ls-files src styles', { encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(js|css)$/.test(f)),
].filter((f) => f !== 'styles/tipografia.css');

describe('tipografía', () => {
  it('ningún archivo nombra una fuente por su cuenta', () => {
    const fijas = archivos.flatMap((f) =>
      [...leer(f).matchAll(/font-family\s*:\s*([^;}\n]{1,60})/g)]
        .filter(([, valor]) => !/^(inherit|var\(--)/.test(valor))
        // La marca de la página pública no lleva la letra de la app.
        .filter((m) => !m.input.slice(m.index - 60, m.index).includes('/* marca:'))
        .map((m) => `${f}: ${m[0]}`)
    );
    expect(fijas).toEqual([]);
  });

  it('las variables de letra de cada hoja apuntan a la global', () => {
    const vars = archivos.flatMap((f) => leer(f).match(/--[a-z]+-font\s*:[^;]+/g) || []);
    expect(vars.map((v) => v.split(':')[1].trim())).toEqual(vars.map(() => 'var(--font-app)'));
  });

  it('las tres páginas la cargan, después de la hoja del mapa', () => {
    for (const f of archivos.slice(0, 3)) expect(leer(f)).toContain('./styles/tipografia.css');
    const html = leer('index.html');
    expect(html.indexOf('./styles/tipografia.css')).toBeGreaterThan(html.indexOf('leaflet.css'));
  });

  it('las fuentes se publican, se guardan sin conexión y salen de la app', () => {
    const urls = [...css.matchAll(/url\('\.\.\/([^']+)'\)/g)].map((m) => m[1]);
    expect(urls).toHaveLength(2);
    expect(css).not.toMatch(/https?:/);
    for (const u of [...urls, 'styles/tipografia.css']) {
      expect(existsSync(u)).toBe(true);
      expect(leer('sw.js')).toContain(`'./${u}'`);
      expect(leer('scripts/pages/build-pages-site.mjs')).toContain(`'${u}'`);
    }
  });
});
