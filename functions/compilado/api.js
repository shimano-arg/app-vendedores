// @ts-nocheck
// GENERADO por `npm run build` desde functions/src. No editar a mano.

// functions/src/api.ts
import { getRequestListener } from "@hono/node-server";

// functions/src/api/app.ts
import { Hono } from "hono";
import { cors } from "hono/cors";
import { routePath } from "hono/route";

// functions/src/api/permisos.ts
var VEN_TODO = ["admin", "gerente", "interno"];
function puedeVerCartera(rol, vendedor) {
  if (!rol) return false;
  if (veTodasLasCarteras(rol)) return true;
  return rol.role === "vendedor" && rol.vendor === vendedor;
}
function veTodasLasCarteras(rol) {
  return typeof rol?.role === "string" && VEN_TODO.includes(rol.role);
}

// functions/src/api/cartera.ts
var resumir = (d) => ({
  vendorKey: d.vendorKey,
  snapshotAt: d.snapshotAt,
  snapshotDate: d.snapshotDate,
  counts: d.counts
});
var claveValida = (v) => v.length > 0 && v.length <= 200 && !v.includes("/") && v !== "." && v !== "..";
async function verCartera(datos, rol, vendedor) {
  if (!claveValida(vendedor)) return { ok: false, motivo: "vendedor_invalido" };
  if (!puedeVerCartera(rol, vendedor)) return { ok: false, motivo: "sin_permiso" };
  const doc = await datos.leer(vendedor);
  return doc ? { ok: true, datos: doc } : { ok: false, motivo: "no_existe" };
}
async function listarCarteras(datos, rol) {
  if (veTodasLasCarteras(rol)) return { ok: true, datos: (await datos.resumenes()).map(resumir) };
  const propia = rol?.vendor;
  if (typeof propia !== "string" || !claveValida(propia) || !puedeVerCartera(rol, propia)) {
    return { ok: false, motivo: "sin_permiso" };
  }
  const doc = await datos.leer(propia);
  return { ok: true, datos: doc ? [resumir(doc)] : [] };
}

// functions/src/api/app.ts
var ESTADO = { sin_permiso: 403, no_existe: 404, vendedor_invalido: 400 };
function responder(c, r) {
  return r.ok ? c.json(r.datos) : c.json({ error: r.motivo }, ESTADO[r.motivo]);
}
function crearApi(deps) {
  const app = new Hono();
  app.use("*", cors({ origin: deps.origenes, allowMethods: ["GET"], maxAge: 3600 }));
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
  });
  app.use("/v1/*", async (c, next) => {
    const token = /^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!token) return c.json({ error: "sin_sesion" }, 401);
    let uid;
    try {
      uid = await deps.verificarToken(token);
    } catch {
      return c.json({ error: "sesion_invalida" }, 401);
    }
    const interruptores = await deps.leerInterruptores();
    if (interruptores?.cartera_api_enabled !== true) return c.json({ error: "apagada" }, 503);
    c.set("rol", await deps.leerRol(uid));
    return next();
  });
  app.get(
    "/v1/cartera",
    async (c) => responder(c, await listarCarteras(deps.cartera, c.get("rol")))
  );
  app.get(
    "/v1/cartera/:vendedor",
    async (c) => responder(c, await verCartera(deps.cartera, c.get("rol"), c.req.param("vendedor")))
  );
  app.notFound((c) => c.json({ error: "ruta_inexistente" }, 404));
  app.onError((e, c) => {
    const codigo = e.code;
    deps.registrarError({
      ruta: routePath(c, -1),
      codigo: String(codigo ?? e.name)
    });
    return c.json({ error: "interno" }, 500);
  });
  return app;
}

// functions/src/api.ts
var VIGENCIA_INTERRUPTORES_MS = 6e4;
function crearManejador({ auth, db, origenes }) {
  let guardado = null;
  const datos = async (foto) => {
    const f = await foto;
    return f.exists ? f.data() : null;
  };
  const app = crearApi({
    origenes,
    verificarToken: async (token) => (await auth.verifyIdToken(token, true)).uid,
    leerRol: (uid) => datos(db.collection("roles").doc(uid).get()),
    leerInterruptores: async () => {
      if (!guardado || guardado.hasta < Date.now()) {
        const valor = await datos(
          db.doc("app_config/feature_flags").get()
        );
        guardado = { valor, hasta: Date.now() + VIGENCIA_INTERRUPTORES_MS };
      }
      return guardado.valor;
    },
    cartera: {
      leer: (vendedor) => datos(db.collection("cartera_vendor").doc(vendedor).get()),
      resumenes: async () => {
        const { docs } = await db.collection("cartera_vendor").select("vendorKey", "snapshotAt", "snapshotDate", "counts").get();
        return docs.map((d) => d.data());
      }
    },
    registrarError: (e) => console.error("api error", e)
  });
  return getRequestListener(app.fetch, { overrideGlobalObjects: false });
}
export {
  crearApi,
  crearManejador
};
