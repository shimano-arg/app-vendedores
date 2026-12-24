// v1653: hoja global del estilo Apple.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX = readFileSync('index.html', 'utf8');
const CSS = readFileSync('styles/apple-global.css', 'utf8');

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
const token = (n) => CSS.match(new RegExp(`${n}: (#[0-9a-f]{6});`))[1];

describe('apple-global.css', () => {
  it('se carga después de apple-design.css, se cachea y se publica', () => {
    expect(INDEX.indexOf('./styles/apple-global.css')).toBeGreaterThan(
      INDEX.indexOf('href="./styles/apple-design.css"')
    );
    expect(readFileSync('sw.js', 'utf8')).toContain("'./styles/apple-global.css'");
    expect(readFileSync('scripts/pages/build-pages-site.mjs', 'utf8')).toContain(
      "'styles/apple-global.css'"
    );
  });

  it.each(['--ap-fill', '--ap-fill-hover', '--ap-green-fill', '--color-danger'])(
    'texto blanco legible sobre %s (4.5:1)',
    (n) => expect(contraste(token(n), '#ffffff')).toBeGreaterThanOrEqual(4.5)
  );

  it.each([
    ['--text-primary', '--bg-secondary'],
    ['--text-muted', '--bg-secondary'],
    ['--color-success', '--color-success-bg'],
    ['--color-warning', '--color-warning-bg'],
    ['--color-danger-strong', '--color-danger-bg'],
  ])('%s legible sobre %s (4.5:1)', (a, b) =>
    expect(contraste(token(a), token(b))).toBeGreaterThanOrEqual(4.5)
  );
});
