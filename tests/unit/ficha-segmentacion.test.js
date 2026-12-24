import { describe, expect, it } from 'vitest';
import {
  isValidSegmentacionValue,
  normalizeSegmentacion,
  SEGMENTACION_FIELD_KEYS,
  SEGMENTACION_FIELDS,
  segmentacionLabel,
} from '../../src/pure/ficha-segmentacion.js';

describe('segmentacion comercial manual', () => {
  it('define las ocho dimensiones del documento', () => {
    expect(SEGMENTACION_FIELD_KEYS).toEqual([
      'categoriaCliente',
      'tipoCliente',
      'especialidad',
      'especialidadSecundaria',
      'tipoPesca',
      'calidadCompra',
      'cicloVida',
      'nivelLealtad',
      'frecuenciaCompra',
    ]);
  });

  it('mantiene las dimensiones independientes y no agrega Alta silenciosamente', () => {
    expect(SEGMENTACION_FIELDS.categoriaCliente.options.map((o) => o.value)).toEqual([
      'D',
      'C',
      'B',
      'A',
      'P',
    ]);
    expect(SEGMENTACION_FIELDS.calidadCompra.options.map((o) => o.value)).toEqual([
      'BAJA_GENERAL',
      'MEDIA',
      'PREMIUM',
    ]);
    expect(isValidSegmentacionValue('categoriaCliente', 'P')).toBe(true);
    expect(isValidSegmentacionValue('calidadCompra', 'ALTA')).toBe(false);
  });

  it('acepta desclasificar, rechaza valores desconocidos y conserva etiquetas', () => {
    expect(isValidSegmentacionValue('cicloVida', '')).toBe(true);
    expect(isValidSegmentacionValue('cicloVida', 'INVENTADO')).toBe(false);
    expect(segmentacionLabel('nivelLealtad', 'ALTO')).toBe('Alto');
    expect(segmentacionLabel('nivelLealtad', '')).toBe('Sin clasificar');
    expect(segmentacionLabel('nivelLealtad', 'INVENTADO')).toBe('Valor no reconocido');
  });

  it('normaliza solo las dimensiones conocidas y no muta la entrada', () => {
    const source = { categoriaCliente: 'A', otroCampo: 'no persistir' };
    const normalized = normalizeSegmentacion(source);
    expect(normalized.categoriaCliente).toBe('A');
    expect(normalized.tipoCliente).toBe('');
    expect(normalized).not.toHaveProperty('otroCampo');
    expect(source).toEqual({ categoriaCliente: 'A', otroCampo: 'no persistir' });
  });
});
