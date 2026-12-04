import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const INDEX = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
const MASTER = readFileSync(
  new URL('../../../src/domains/master-clientes.js', import.meta.url),
  'utf8'
);

describe('Ficha Cliente — segmentación comercial', () => {
  it('renderiza las ocho dimensiones y el estado pendiente de Calidad de Compra', () => {
    for (const id of [
      'fc-seg-categoria',
      'fc-seg-tipo',
      'fc-seg-especialidad',
      'fc-seg-especialidad-sec',
      'fc-seg-pesca',
      'fc-seg-calidad',
      'fc-seg-ciclo',
      'fc-seg-lealtad',
      'fc-seg-frecuencia',
    ]) {
      expect(INDEX).toContain(`id="${id}"`);
    }
    const qualityBlock = INDEX.slice(
      INDEX.indexOf('id="fc-seg-calidad"'),
      INDEX.indexOf('id="fc-seg-ciclo"')
    );
    expect(qualityBlock).not.toContain('<option value="ALTA">Alta</option>');
    expect(INDEX).toContain('queda pendiente de definici&oacute;n comercial');
  });

  it('persiste bajo segmentacionComercial y no reutiliza cliTipo', () => {
    expect(INDEX).toContain(
      "saveClientCategoriaFromModal('segmentacionComercial.categoriaCliente'"
    );
    expect(INDEX).toContain(
      "saveClientCategoriaFromModal('segmentacionComercial.frecuenciaCompra'"
    );
    expect(MASTER).toContain("fieldPath.startsWith('segmentacionComercial.')");
    expect(MASTER).toContain("update['segmentacionComercial.' + segmentacionField]");
  });

  it('mantiene la compatibilidad de los campos históricos de descuentos', () => {
    expect(INDEX).toContain("saveClientCategoriaFromModal('cliTipo'");
    expect(INDEX).toContain('Configuraci&oacute;n hist&oacute;rica de descuentos y perfil');
    expect(MASTER).toContain("if (typeof canWrite === 'function' && canWrite()) return true;");
  });
});
