import { NextRequest, NextResponse } from 'next/server';

/**
 * R17 Frente E — Middleware: auth gating edge + redirect canonico.
 *
 * Responsabilidades:
 *  1. Redirect 301 /catalog -> /productos (ruta canonica).
 *  2. Gate basico por cookie de sesion (sv_token):
 *     - Rutas protegidas sin token => redirect a /login?next=<path>.
 *     - NO decodifica el token aqui (requiere firebase-admin en el runtime
 *       node, no disponible en Edge). Solo verifica *presencia* para evitar
 *       un render completo sin sesion. La autorizacion real sigue siendo
 *       server-side en Hono (defense-in-depth: §9 R17).
 *
 * Rutas publicas (anonimo OK): /, /login, /productos (read-only, legacy sin
 * auth gate), /api/health, /_next/*, /manifest.json, /sw.js, /icons/*.
 *
 * NO persiste informacion sensible (CLAUDE.md privacidad).
 */

const PROTECTED_PREFIXES = [
  // R20: `/inicio` nuevo landing autenticado. El resto son las rutas
  // originales de R17 Frente E sin tocar (para no romper specs
  // e2e-stub-auth que asumen `/productos`, `/planner`, `/exportaciones`
  // como publicas).
  '/inicio',
  '/pedidos',
  '/stock-asignado',
  '/backorder',
  '/lista-de-espera',
  '/reparto',
  '/admin',
  '/buyer',
  '/forecast',
  '/targets',
  '/seguimiento',
  '/notifications',
  '/clientes',
  '/vendedor',
  '/catalog', // sera redirigido, pero el gate aplica igual
  '/permisos',
  '/usuarios',
  // R20 §11: completar paridad de rol-gate a las rutas nuevas R18.
  // Nota: /productos es read-only por decision legacy; no se gatear aqui.
  '/planner',
  '/exportaciones',
] as const;

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;

  // 1) Redirect canonico /catalog -> /productos (preserva querystring).
  if (pathname === '/catalog' || pathname.startsWith('/catalog/')) {
    const dest = req.nextUrl.clone();
    dest.pathname = pathname.replace(/^\/catalog/, '/productos');
    return NextResponse.redirect(dest, 308);
  }

  // 2) Gate auth por cookie. NO decodifica (Edge runtime).
  if (isProtected(pathname)) {
    const token = req.cookies.get('sv_token')?.value;
    if (!token) {
      const login = req.nextUrl.clone();
      login.pathname = '/login';
      login.search = `?next=${encodeURIComponent(pathname + search)}`;
      return NextResponse.redirect(login, 302);
    }
  }

  return NextResponse.next();
}

/**
 * Matcher: ejecutar middleware solo en rutas que lo necesitan. Excluye
 * assets estaticos y PWA bits para no pagar overhead en cada request.
 */
export const config = {
  matcher: [
    // R20: excluir /api/* (Route Handlers propios del Next.js como
    // /api/session no requieren sv_token todavia — justamente lo
    // setean). El Hono API corre en otro puerto y tiene su propio
    // middleware de auth (requireAuth / devAuthMiddleware).
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|sw.js|icons/|robots.txt|api/).*)',
  ],
};
