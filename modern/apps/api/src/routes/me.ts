import { Hono } from 'hono';
import { requireAuth, type AuthVariables } from '../middleware/auth.js';
import { devAuthMiddleware, isDevAuthModeEnabled } from '../middleware/auth-dev.js';

/**
 * /me y /api/me — devuelven el usuario autenticado (shape minimo).
 *
 * Switch de middleware:
 *   - Si AUTH_MODE=emulator + NODE_ENV=development  -> devAuthMiddleware.
 *   - Resto                                          -> requireAuth (prod).
 *
 * NO filtra secrets. NO toca tabla users si no hace falta (el token ya trae
 * el shape completo que la UI necesita).
 */

export const meRoute = new Hono<{ Variables: AuthVariables }>();

const authMiddleware = isDevAuthModeEnabled() ? devAuthMiddleware : requireAuth;

meRoute.use('/me', authMiddleware);
meRoute.use('/api/me', authMiddleware);

meRoute.get('/me', (c) => {
  const auth = c.get('auth');
  if (!auth) return c.json({ error: 'unauthorized', code: 'auth_not_resolved' }, 401);
  return c.json(
    {
      userId: auth.userId,
      email: auth.email,
      role: auth.role,
      vendorKey: auth.vendorKey,
      authMode: isDevAuthModeEnabled() ? 'dev-emulator' : 'prod',
    },
    200,
  );
});

meRoute.get('/api/me', (c) => {
  const auth = c.get('auth');
  if (!auth) return c.json({ error: 'unauthorized', code: 'auth_not_resolved' }, 401);
  return c.json(
    {
      userId: auth.userId,
      email: auth.email,
      role: auth.role,
      vendorKey: auth.vendorKey,
      authMode: isDevAuthModeEnabled() ? 'dev-emulator' : 'prod',
    },
    200,
  );
});
