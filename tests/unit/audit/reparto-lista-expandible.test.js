// Reparto mantiene la misma lógica de asignación, pero presenta cada ingreso
// como una tarjeta expandible para que el modal pueda manejar muchos SKUs sin
// mostrar todas las filas a la vez.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');

describe('reparto: lista expandible', () => {
  it('usa details/summary y conserva el identificador del ingreso', () => {
    const i = html.indexOf('function _repartoBuildCard(ing, options)');
    expect(i).toBeGreaterThan(0);
    const section = html.slice(i, i + 4_000);

    expect(section).toContain("document.createElement('details')");
    expect(section).toContain("document.createElement('summary')");
    expect(section).toContain("card.setAttribute('data-ingreso-id', ing._id)");
    expect(section).toContain("className = 'reparto-apple-chevron'");
  });

  it('abre solo la primera tarjeta sin cambiar los handlers de reparto', () => {
    const i = html.indexOf('// Un card por ingreso.');
    expect(i).toBeGreaterThan(0);
    const section = html.slice(i, i + 900);

    expect(section).toContain('matches.forEach((ing, idx)');
    expect(section).toContain('_previousOpenIds.has(ing._id)');
    expect(section).toContain('_repartoBuildCard(ing, { open: _open })');
    expect(html).toContain('oninput="_repartoRecalc(this)"');
    expect(html).toContain('btn.onclick = () => _repartoApply(ing._id);');
  });

  it('oculta el marcador nativo y rota el indicador al expandir', () => {
    const i = html.indexOf('.reparto-apple-card>summary');
    expect(i).toBeGreaterThan(0);
    const css = html.slice(i, i + 1_200);

    expect(css).toContain('::-webkit-details-marker{display:none}');
    expect(css).toContain('.reparto-apple-card[open] .reparto-apple-chevron');
  });
});
