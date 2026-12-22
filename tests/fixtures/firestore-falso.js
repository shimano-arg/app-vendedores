/** Como Firestore: undefined en cualquier nivel rechaza la escritura. */
function exigirSinUndefined(v, ruta = '') {
  if (v === undefined) throw new Error(`undefined en ${ruta}`);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    for (const [k, x] of Object.entries(v)) exigirSinUndefined(x, `${ruta}.${k}`);
  }
}

/** `update` de Firestore: una clave con puntos cambia solo ese campo de adentro. */
export function conCambios(doc, data) {
  const out = structuredClone(doc);
  for (const [ruta, valor] of Object.entries(data)) {
    const partes = ruta.split('.');
    const ultimo = partes.pop();
    let x = out;
    for (const p of partes) x = x[p] ??= {};
    x[ultimo] = valor;
  }
  return out;
}

/**
 * Firestore falso: lecturas clonadas, escrituras aplicadas solo si la
 * transacción termina bien, y error si se lee después de escribir.
 */
export function makeDb(estado) {
  const ops = [];
  const consultas = [];
  let autoId = 0;
  let transacciones = 0;
  let cola = Promise.resolve();
  const leer = (col, id) => {
    const d = estado[col]?.[id];
    const copia = d === undefined ? undefined : structuredClone(d);
    return { id, exists: d !== undefined, data: () => copia, ref: refDe(col, id) };
  };
  const refDe = (col, id) => ({
    id,
    col,
    get: async () => leer(col, id),
    set: async (data) => {
      exigirSinUndefined(data, `${col}/${id}`);
      estado[col] ||= {};
      estado[col][id] = structuredClone(data);
    },
    update: async (data) => {
      if (!estado[col]?.[id]) throw new Error('NOT_FOUND');
      estado[col][id] = conCambios(estado[col][id], structuredClone(data));
    },
    delete: async () => {
      delete estado[col]?.[id];
    },
  });
  /** Fuera de la transacción también se puede leer: `where(...).limit(n).get()`. */
  const consulta = (col, campo, valor, previos = [], op = '==') => {
    const filtros = [...previos, ...(campo ? [[campo, valor, op]] : [])];
    const q = {
      col,
      campo,
      valor,
      limit: () => q,
      where: (c, o, v) => consulta(col, c, v, filtros, o),
      async get() {
        const docs = Object.keys(estado[col] || {})
          .filter((id) =>
            filtros.every(([c, v, o]) => ((estado[col][id][c] ?? null) === v) === (o !== '!='))
          )
          .map((id) => leer(col, id));
        return { docs, empty: !docs.length, forEach: (f) => docs.forEach(f) };
      },
    };
    return q;
  };
  const fbDb = {
    collection: (col) => ({
      doc: (id) => refDe(col, id ?? `auto-${++autoId}`),
      where: (campo, op, valor) => consulta(col, campo, valor, [], op),
      get: () => consulta(col).get(),
    }),
    doc: (ruta) => refDe(...ruta.split('/')),
    /** De a una: Firestore reintenta la que leyó algo que otra cambió. */
    runTransaction(fn) {
      const r = cola.then(() => this.correrTransaccion(fn));
      cola = r.catch(() => {});
      return r;
    },
    async correrTransaccion(fn) {
      transacciones++;
      const pendientes = [];
      const escribir = (tipo) => (ref, data) => {
        exigirSinUndefined(data, `${ref.col}/${ref.id}`);
        if (tipo === 'update' && !estado[ref.col]?.[ref.id]) throw new Error('NOT_FOUND');
        pendientes.push({ tipo, col: ref.col, id: ref.id, data: structuredClone(data) });
      };
      const r = await fn({
        get: async (x) => {
          if (pendientes.length) throw new Error('lectura después de escribir');
          if (x.campo) {
            consultas.push(x);
            const docs = Object.keys(estado[x.col] || {})
              .filter((id) => estado[x.col][id][x.campo] === x.valor)
              .map((id) => leer(x.col, id));
            return { docs };
          }
          consultas.push({ col: x.col, id: x.id });
          return leer(x.col, x.id);
        },
        set: escribir('set'),
        update: escribir('update'),
        delete: (ref) => pendientes.push({ tipo: 'delete', col: ref.col, id: ref.id }),
      });
      for (const p of pendientes) {
        estado[p.col] ||= {};
        if (p.tipo === 'delete') delete estado[p.col][p.id];
        else
          estado[p.col][p.id] = p.tipo === 'set' ? p.data : conCambios(estado[p.col][p.id], p.data);
      }
      ops.push(...pendientes);
      return r;
    },
  };
  return { fbDb, ops, consultas, transacciones: () => transacciones };
}
