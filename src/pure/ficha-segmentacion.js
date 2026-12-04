// @ts-check
/**
 * Modelo manual de segmentacion comercial para Ficha Cliente.
 *
 * Estas dimensiones son independientes de los campos historicos de la ficha.
 * En particular, `cliTipo` conserva su semantica legacy de descuentos y no se
 * reutiliza como categoria comercial para evitar cambiar precios existentes.
 */

/** @typedef {{key: string, label: string, options: ReadonlyArray<{value: string, label: string}>}} SegmentacionField */

/**
 * @param {string} value
 * @param {string} label
 * @returns {{value: string, label: string}}
 */
const option = (value, label) => Object.freeze({ value, label });

/** @type {Readonly<Record<string, SegmentacionField>>} */
export const SEGMENTACION_FIELDS = Object.freeze({
  categoriaCliente: Object.freeze({
    key: 'categoriaCliente',
    label: 'Categoría de cliente',
    options: Object.freeze([
      option('D', 'D — Bajo valor'),
      option('C', 'C — Cliente básico'),
      option('B', 'B — Cliente consolidado'),
      option('A', 'A — Cliente estratégico'),
      option('P', 'P — Cliente Premium'),
    ]),
  }),
  tipoCliente: Object.freeze({
    key: 'tipoCliente',
    label: 'Tipo de cliente',
    options: Object.freeze([
      option('CHICO', 'Chico'),
      option('MEDIANO', 'Mediano'),
      option('GRANDE', 'Grande'),
    ]),
  }),
  especialidad: Object.freeze({
    key: 'especialidad',
    label: 'Especialidad principal',
    options: Object.freeze([
      option('MULTIRUBRO', 'Multirubro'),
      option('MAYORISTA', 'Mayorista'),
      option('LODGE', 'Lodge'),
      option('GUIA', 'Guía'),
      option('VENTAS_ESPECIALES', 'Ventas especiales'),
    ]),
  }),
  especialidadSecundaria: Object.freeze({
    key: 'especialidadSecundaria',
    label: 'Especialidad secundaria',
    options: Object.freeze([
      option('MULTIRUBRO', 'Multirubro'),
      option('MAYORISTA', 'Mayorista'),
      option('LODGE', 'Lodge'),
      option('GUIA', 'Guía'),
      option('VENTAS_ESPECIALES', 'Ventas especiales'),
    ]),
  }),
  tipoPesca: Object.freeze({
    key: 'tipoPesca',
    label: 'Especialidad por tipo de pesca',
    options: Object.freeze([
      option('AGUA_DULCE', 'Agua dulce'),
      option('AGUA_SALADA', 'Agua salada'),
      option('MIX', 'Mix'),
    ]),
  }),
  calidadCompra: Object.freeze({
    key: 'calidadCompra',
    label: 'Calidad de compra',
    // El documento detallado define Baja General / Media / Premium. La
    // matriz menciona ademas "Alta"; no se agrega hasta resolver la decision.
    options: Object.freeze([
      option('BAJA_GENERAL', 'Baja general'),
      option('MEDIA', 'Media'),
      option('PREMIUM', 'Premium'),
    ]),
  }),
  cicloVida: Object.freeze({
    key: 'cicloVida',
    label: 'Ciclo de vida',
    options: Object.freeze([
      option('NUEVO', 'Nuevo'),
      option('EN_CRECIMIENTO', 'En crecimiento'),
      option('MADURO', 'Maduro'),
      option('CON_POTENCIAL', 'Con potencial'),
      option('EN_RIESGO', 'En riesgo'),
    ]),
  }),
  nivelLealtad: Object.freeze({
    key: 'nivelLealtad',
    label: 'Nivel de lealtad',
    options: Object.freeze([
      option('ALTO', 'Alto'),
      option('MEDIO', 'Medio'),
      option('BAJO', 'Bajo'),
    ]),
  }),
  frecuenciaCompra: Object.freeze({
    key: 'frecuenciaCompra',
    label: 'Frecuencia de compra',
    options: Object.freeze([
      option('ALTA', 'Alta'),
      option('MEDIA', 'Media'),
      option('BAJA', 'Baja'),
    ]),
  }),
});

export const SEGMENTACION_FIELD_KEYS = Object.freeze(Object.keys(SEGMENTACION_FIELDS));

/**
 * @param {string} field
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidSegmentacionValue(field, value) {
  if (value === '' || value === null || value === undefined) return true;
  const spec = SEGMENTACION_FIELDS[field];
  return Boolean(spec && spec.options.some((item) => item.value === String(value)));
}

/**
 * Devuelve una copia segura con solo las ocho dimensiones conocidas.
 * Los campos vacios se conservan como vacios para permitir desclasificar.
 * @param {any} value
 * @returns {Record<string, string>}
 */
export function normalizeSegmentacion(value) {
  const input = value && typeof value === 'object' ? value : {};
  /** @type {Record<string, string>} */
  const result = {};
  for (const field of SEGMENTACION_FIELD_KEYS) {
    const raw = input[field];
    result[field] = raw === null || raw === undefined ? '' : String(raw);
  }
  return result;
}

/**
 * @param {string} field
 * @param {unknown} value
 * @returns {string}
 */
export function segmentacionLabel(field, value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (!text) return 'Sin clasificar';
  const spec = SEGMENTACION_FIELDS[field];
  const match = spec && spec.options.find((item) => item.value === text);
  return match ? match.label : 'Valor no reconocido';
}
