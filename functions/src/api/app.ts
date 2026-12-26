import { type Context, Hono } from 'hono';
import { cors } from 'hono/cors';
import { routePath } from 'hono/route';
import { type DatosCartera, listarCarteras, type Resultado, verCartera } from './cartera';
import type { Rol } from './permisos';

export interface DepsApi {
  /** Devuelve el uid o falla si el token no sirve. */
  verificarToken(token: string): Promise<string>;
  leerRol(uid: string): Promise<Rol | null>;
  /** Documento app_config/feature_flags. */
  leerInterruptores(): Promise<Record<string, unknown> | null>;
  cartera: DatosCartera;
  /** Solo código y ruta: nunca datos de clientes, tokens ni correos. */
  registrarError(datos: { ruta: string; codigo: string }): void;
  origenes: string[];
}

type Entorno = { Variables: { rol: Rol | null } };

const ESTADO = { sin_permiso: 403, no_existe: 404, vendedor_invalido: 400 } as const;

function responder<T>(c: Context, r: Resultado<T>) {
  return r.ok ? c.json(r.datos) : c.json({ error: r.motivo }, ESTADO[r.motivo]);
}

export function crearApi(deps: DepsApi) {
  const app = new Hono<Entorno>();

  app.use('*', cors({ origin: deps.origenes, allowMethods: ['GET'], maxAge: 3600 }));
  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
  });

  // Orden a propósito: sin token válido no se hace ninguna lectura.
  app.use('/v1/*', async (c, next) => {
    const token = /^Bearer (\S+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!token) return c.json({ error: 'sin_sesion' }, 401);
    let uid: string;
    try {
      uid = await deps.verificarToken(token);
    } catch {
      return c.json({ error: 'sesion_invalida' }, 401);
    }
    const interruptores = await deps.leerInterruptores();
    if (interruptores?.cartera_api_enabled !== true) return c.json({ error: 'apagada' }, 503);
    c.set('rol', await deps.leerRol(uid));
    return next();
  });

  app.get('/v1/cartera', async (c) =>
    responder(c, await listarCarteras(deps.cartera, c.get('rol')))
  );
  app.get('/v1/cartera/:vendedor', async (c) =>
    responder(c, await verCartera(deps.cartera, c.get('rol'), c.req.param('vendedor')))
  );

  app.notFound((c) => c.json({ error: 'ruta_inexistente' }, 404));
  app.onError((e, c) => {
    const codigo = (e as { code?: unknown }).code;
    deps.registrarError({
      ruta: routePath(c, -1),
      codigo: String(codigo ?? e.name),
    });
    return c.json({ error: 'interno' }, 500);
  });
  return app;
}
