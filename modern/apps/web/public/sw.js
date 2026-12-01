/* R17 Frente E — Service Worker nuevo (no legacy port).
 *
 * Objetivos:
 *  - Habilitar instalacion PWA (manifest + SW registrado).
 *  - Mejorar latencia percibida para navegacion repetida.
 *  - NO interceptar escrituras (POST/PUT/PATCH/DELETE) — pasan directo.
 *  - NO almacenar informacion comercial local (no IndexedDB, no cache de
 *    endpoints de datos).
 *  - Fail-fast si offline en navegacion: pantalla clara, sin stale data.
 *
 * Estrategias:
 *  - navegacion HTML: network-first, con fallback a /offline (HTML cache).
 *  - /_next/static/* (hash en URL): cache-first (inmutable).
 *  - /icons/*: cache-first.
 *  - /api/*: NUNCA cache; delega siempre a red (GET y mutaciones).
 *  - Mutaciones (POST/PUT/PATCH/DELETE) sobre cualquier URL: pass-through.
 *
 * Este archivo NO importa el SW legacy (`public/sw-v*.js` del monolito):
 * es un reinicio limpio y conservador. Ver R17 §9.
 */

const SW_VERSION = 'r17-frente-e-v1';
const STATIC_CACHE = `sv-static-${SW_VERSION}`;
const SHELL_CACHE = `sv-shell-${SW_VERSION}`;
const OFFLINE_URL = '/offline';

const PRECACHE_STATIC = ['/manifest.json', '/icons/icon-192.svg', '/icons/icon-512.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await cache.addAll(PRECACHE_STATIC);
      // Shell: precachear /offline para fallback de navegacion.
      try {
        const shell = await caches.open(SHELL_CACHE);
        const res = await fetch(OFFLINE_URL, { credentials: 'omit' });
        if (res.ok) await shell.put(OFFLINE_URL, res.clone());
      } catch {
        // Offline en el install: continua. Next intentara en runtime.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => !k.endsWith(SW_VERSION))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.json'
  );
}

function isApi(url) {
  return url.pathname.startsWith('/api/') || url.pathname.startsWith('/tx/');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // NUNCA interceptar mutaciones. Pass-through directo.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return;
  }

  const url = new URL(req.url);

  // API GET: network-only (no cache de info comercial).
  if (isApi(url)) {
    // No respondWith: dejar que la red actue nativa, sin caching layer.
    return;
  }

  // Static assets hashed: cache-first.
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req)
          .then((res) => {
            if (res.ok && req.url.startsWith(self.location.origin)) {
              const clone = res.clone();
              caches.open(STATIC_CACHE).then((c) => c.put(req, clone));
            }
            return res;
          })
          .catch(() => Response.error());
      }),
    );
    return;
  }

  // Navegacion HTML: network-first con fallback a /offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            // No cacheamos HTML dinamico — podria contener datos de negocio.
            // Solo /offline ya fue precacheado.
          }
          return res;
        })
        .catch(async () => {
          const shell = await caches.open(SHELL_CACHE);
          const cached = await shell.match(OFFLINE_URL);
          if (cached) return cached;
          return new Response('Sin conexion. Reintenta cuando tengas red.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
    return;
  }

  // Resto: dejar a la red (sin cache).
});

// Rechazar mensajes de sincronizacion background: no permitimos escrituras
// offline (R17 §9).
self.addEventListener('sync', () => {
  // Intencionalmente vacio: no reproducir cola de escrituras.
});
