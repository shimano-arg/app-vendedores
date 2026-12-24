import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { structuredLogger, log, snapshotMetrics } from './middleware/logger.js';
import { healthRoute } from './routes/health.js';
import { meRoute } from './routes/me.js';
import { vendedorRoute } from './routes/vendedor.js';
import { pedidosRoute } from './routes/pedidos.js';
import { productosRoute } from './routes/productos.js';
import { clientesRoute } from './routes/clientes.js';
import { catalogRoute } from './routes/catalog.js';
import { vendedorSecureRoute } from './routes/vendedor-secure.js';
import { usersRoute } from './routes/users.js';
import { permissionsRoute } from './routes/permissions.js';
import { transaccionalRoute } from './routes/transaccional.js';
import { buyerRoute } from './routes/buyer.js';
import { forecastRoute } from './routes/forecast.js';
import { targetsRoute } from './routes/targets.js';
import { seguimientoRoute } from './routes/seguimiento.js';
import { notificationsRoute } from './routes/notifications.js';
import { plannerRoute } from './routes/planner.js';
import { exportsRoute } from './routes/exports.js';
// R18 Frente C — internal workers (service token) + reparto import.
import { internalRoute } from './routes/internal.js';
import { repartoImportRoute } from './routes/reparto-import.js';
import { env } from './env.js';
import type { AuthVariables } from './middleware/auth.js';

/**
 * Factory de la app Hono. Export separado del listen() para que
 * los tests puedan importar la app sin abrir sockets.
 *
 * Orden del middleware importa:
 *   1. secureHeaders (CSP/XFO/HSTS basicos).
 *   2. CORS (allowlist).
 *   3. structuredLogger (requestId + metrics).
 *   4. Routes (algunas montan requireAuth internamente).
 *   5. 404 / onError.
 */
export function buildApp() {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.use('*', secureHeaders());
  app.use(
    '*',
    cors({
      origin: env.API_CORS_ORIGIN.split(',').map((s) => s.trim()),
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
      credentials: true,
    }),
  );
  app.use('*', structuredLogger);

  // Rutas publicas (health) + fixtures legacy sin auth (tests existentes).
  app.route('/', healthRoute);
  // R19 Frente A: /me y /api/me (auth switch prod/dev-emulator).
  app.route('/', meRoute);
  app.route('/', vendedorRoute);
  app.route('/', pedidosRoute);
  app.route('/', productosRoute);
  app.route('/', clientesRoute);

  // Modulo Catalogo + endpoints sensibles (CON auth).
  app.route('/', catalogRoute);
  app.route('/', vendedorSecureRoute);

  // R14 §10 Bloque A: Usuarios + Permisos (CON auth).
  app.route('/', usersRoute);
  app.route('/', permissionsRoute);

  // R14 Bloque B — rutas transaccionales (Pedidos tx + Stock + ASIG + BO + Waitlist + Reparto).
  // Todas bajo /tx/* y requieren auth.
  app.route('/', transaccionalRoute);

  // R15 §9 Bloque C (1-3): Buyer + Forecast + Targets (CON auth).
  app.route('/', buyerRoute);
  app.route('/', forecastRoute);
  app.route('/', targetsRoute);

  // R15 §9 Bloque C — Seguimiento comercial + Notificaciones (CON auth).
  app.route('/', seguimientoRoute);
  app.route('/', notificationsRoute);

  // R15 Bloque C §9 — Planner Kanban + Exportaciones. Requieren auth.
  app.route('/', plannerRoute);
  app.route('/', exportsRoute);

  // R18 Frente C §9/§10 — endpoints internos + reparto import.
  app.route('/', internalRoute);
  app.route('/', repartoImportRoute);

  // Endpoint de metricas (solo admin). No expone datos de negocio.
  app.get('/metrics', (c) => {
    // Nota: en prod gatear con requireRole(['admin']). En scaffold lo dejamos
    // abierto para debugging de los tests, con warning explicito.
    if (env.APP_ENV !== 'dev' && env.APP_ENV !== 'test') {
      return c.json({ error: 'forbidden' }, 403);
    }
    return c.json({ env: env.APP_ENV, metrics: snapshotMetrics() });
  });

  app.notFound((c) => c.json({ error: 'not_found', path: c.req.path }, 404));

  /**
   * Error handler central. Reglas:
   *  - Loggea FULL (stack, code) server-side via logger estructurado.
   *  - Responde al cliente con shape minimo: error + requestId.
   *  - NUNCA incluye err.message, err.stack ni paths internos.
   */
  app.onError((err, c) => {
    const reqId = c.get('requestId') ?? 'unknown';
    log('error', 'unhandled_error', {
      reqId,
      name: err.name,
      // Log server-side OK. No se filtra al cliente.
      message: err.message,
      stack: err.stack,
      path: c.req.path,
      method: c.req.method,
    });
    return c.json({ error: 'internal_error', requestId: reqId }, 500);
  });

  return app;
}
