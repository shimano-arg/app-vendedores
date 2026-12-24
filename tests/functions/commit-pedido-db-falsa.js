/**
 * Firestore falso para commitPedidoCore: lecturas clonadas, escrituras aplicadas
 * solo si la transacción termina bien, error al leer después de escribir y al
 * escribir undefined. Los ids automáticos son correlativos.
 */
export const AHORA = new Date('2026-12-15T12:00:00.000Z');
export const AT = AHORA.toISOString();
/** Hora de la foto de stock, como Timestamp. */
export const HACE_UN_MINUTO = { toMillis: () => AHORA.getTime() - 60_000 };

const esPlano = (v) =>
  v && typeof v === 'object' && !(v instanceof Date) && typeof v.toMillis !== 'function';

function clonar(v) {
  if (Array.isArray(v)) return v.map(clonar);
  if (!esPlano(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clonar(x)]));
}

function exigirGuardable(v, ruta) {
  if (v === undefined || typeof v === 'function') throw new Error(`valor inválido en ${ruta}`);
  if (esPlano(v)) for (const [k, x] of Object.entries(v)) exigirGuardable(x, `${ruta}.${k}`);
}

export function makeDb(estado) {
  const ops = [];
  const lecturas = [];
  let autoId = 0;
  /** Confirmaciones que fallan por contención, después de correr la función. */
  const contencion = { fallas: 0, alFallar: () => {} };

  const aplicar = ({ tipo, col, id, data }) => {
    estado[col] ||= {};
    if (tipo === 'delete') delete estado[col][id];
    else estado[col][id] = tipo === 'update' ? { ...estado[col][id], ...data } : data;
  };
  const leerDoc = (col, id) => {
    const copia = clonar(estado[col]?.[id]);
    return { id, exists: copia !== undefined, data: () => copia, ref: refDe(col, id) };
  };
  const refDe = (col, id) => ({ id, col, get: async () => leerDoc(col, id) });
  const consulta = (col, filtros = []) => ({
    col,
    filtros,
    where: (campo, op, valor) => consulta(col, [...filtros, { campo, op, valor }]),
    limit: () => consulta(col, filtros),
    doc: (id) => refDe(col, id ?? `auto-${++autoId}`),
    async add(data) {
      exigirGuardable(data, col);
      const id = `auto-${++autoId}`;
      aplicar({ tipo: 'set', col, id, data: clonar(data) });
      return { id };
    },
    async get() {
      const docs = Object.keys(estado[col] || {})
        .filter((id) =>
          filtros.every(({ campo, op, valor }) => {
            const v = estado[col][id][campo];
            return op === 'in' ? valor.includes(v) : v === valor;
          })
        )
        .map((id) => leerDoc(col, id));
      return { docs, empty: !docs.length, size: docs.length, forEach: (f) => docs.forEach(f) };
    },
  });

  const fbDb = {
    collection: (col) => consulta(col),
    doc: (ruta) => refDe(...ruta.split('/')),
    async runTransaction(fn) {
      const pendientes = [];
      const escribir = (tipo) => (ref, data) => {
        exigirGuardable(data, `${ref.col}/${ref.id}`);
        if (tipo === 'update' && !estado[ref.col]?.[ref.id]) throw new Error('NOT_FOUND');
        pendientes.push({ tipo, col: ref.col, id: ref.id, data: clonar(data) });
      };
      const r = await fn({
        get: async (x) => {
          if (pendientes.length) throw new Error('lectura después de escribir');
          lecturas.push(x.filtros ? `${x.col}?` : `${x.col}/${x.id}`);
          return x.get();
        },
        set: escribir('set'),
        update: escribir('update'),
        delete: (ref) => pendientes.push({ tipo: 'delete', col: ref.col, id: ref.id }),
      });
      if (contencion.fallas > 0) {
        contencion.fallas--;
        contencion.alFallar();
        throw new Error('contención simulada');
      }
      pendientes.forEach(aplicar);
      ops.push(...pendientes);
      return r;
    },
  };
  return { fbDb, ops, lecturas, contencion, estado };
}

/** Deja terminar los registros que se escriben sin esperar. */
export const asentar = () => new Promise((r) => setTimeout(r, 0));
