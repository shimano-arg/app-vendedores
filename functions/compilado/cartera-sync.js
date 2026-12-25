// @ts-nocheck
// GENERADO por `npm run build` desde functions/src. No editar a mano.

// src/shared/cartera/filtros.ts
var mayorQue = (dias, tope) => dias !== null && dias !== void 0 && dias > tope;
var GRUPOS = {
  baseActiva90d: (c) => c.diasSinCompra !== null && c.diasSinCompra !== void 0 && c.diasSinCompra <= 90,
  dormidosVisita30d: (c) => mayorQue(c.diasSinVisitaPresencial, 30),
  dormidosCompra90d: (c) => mayorQue(c.diasSinCompra, 90),
  nuncaVisitados: (c) => c.ultimaVisitaPresencial === null || c.ultimaVisitaPresencial === void 0,
  nuncaCompraron: (c) => c.ultimaCompra === null || c.ultimaCompra === void 0
};
function computeCounts(clientes) {
  const contar = (grupo) => clientes.filter(GRUPOS[grupo]).length;
  return {
    total: clientes.length,
    baseActiva90d: contar("baseActiva90d"),
    dormidosVisita30d: contar("dormidosVisita30d"),
    dormidosCompra90d: contar("dormidosCompra90d"),
    nuncaVisitados: contar("nuncaVisitados"),
    nuncaCompraron: contar("nuncaCompraron")
  };
}

// functions/src/cartera-sync.ts
var CONSULTA = "SELECT * FROM `app-vendedores-shimano.shimano_app.v_cartera_vendor`";
function fechaIso(v) {
  if (v === null || v === void 0) return null;
  if (typeof v === "string") return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && typeof v.value === "string") return v.value;
  return null;
}
function normalizeClienteRow(fila) {
  return {
    clientId: fila.client_id,
    cardCode: fila.card_code ?? null,
    clientName: fila.client_name ?? null,
    provincia: fila.province ?? null,
    localidad: fila.loc_name ?? null,
    cliTipo: fila.cli_tipo ?? null,
    ultimaVisitaPresencial: fechaIso(fila.ultima_visita_presencial),
    diasSinVisitaPresencial: fila.dias_sin_visita_presencial ?? null,
    ultimoContacto: fechaIso(fila.ultimo_contacto),
    diasSinContacto: fila.dias_sin_contacto ?? null,
    ultimaCompra: fechaIso(fila.ultima_compra),
    diasSinCompra: fila.dias_sin_compra ?? null,
    facturado12M: Number(fila.facturado_12m) || 0,
    deudaAbierta: Number(fila.deuda_abierta) || 0
  };
}
function fechaArgentina(d) {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(d);
  const parte = (tipo, vacio) => partes.find((p) => p.type === tipo)?.value ?? vacio;
  return `${parte("year", "0000")}-${parte("month", "00")}-${parte("day", "00")}`;
}
async function handleSyncCarteraVendor(deps) {
  const log = deps.log || (() => {
  });
  const ahora = /* @__PURE__ */ new Date();
  const snapshotAt = ahora.toISOString();
  const snapshotDate = fechaArgentina(ahora);
  const [filas] = await deps.bqClient.query(CONSULTA);
  log("syncCarteraVendor: BQ rows fetched", { count: filas.length });
  const porVendedor = /* @__PURE__ */ new Map();
  for (const fila of filas) {
    const clave = fila.vendor_key;
    if (!clave) continue;
    const lista = porVendedor.get(clave);
    if (lista) lista.push(normalizeClienteRow(fila));
    else porVendedor.set(clave, [normalizeClienteRow(fila)]);
  }
  const coleccion = deps.fbDb.collection("cartera_vendor");
  const escrituras = deps.fbDb.batch();
  for (const [vendorKey, clientes] of porVendedor) {
    escrituras.set(coleccion.doc(vendorKey), {
      vendorKey,
      vendorNameDisplay: vendorKey,
      snapshotAt,
      snapshotDate,
      counts: computeCounts(clientes),
      clientes
    });
  }
  await escrituras.commit();
  log("syncCarteraVendor: wrote vendors", { count: porVendedor.size });
  const existentes = await coleccion.get();
  const borrados = deps.fbDb.batch();
  let deletedOrphans = 0;
  existentes.forEach((doc) => {
    if (!porVendedor.has(doc.id)) {
      borrados.delete(doc.ref);
      deletedOrphans++;
    }
  });
  if (deletedOrphans > 0) {
    await borrados.commit();
    log("syncCarteraVendor: deleted orphans", { count: deletedOrphans });
  }
  return {
    vendorsProcessed: porVendedor.size,
    totalClientes: filas.length,
    deletedOrphans,
    snapshotAt,
    snapshotDate
  };
}
export {
  computeCounts,
  handleSyncCarteraVendor,
  normalizeClienteRow
};
