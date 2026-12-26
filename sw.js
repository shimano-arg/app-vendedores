// Service worker de la PWA Shimano Vendedores.
// Estrategia por tipo de request:
// - index.html: network-first con fallback a cache. Cambia seguido.
// - stock.json: SIEMPRE network-first sin cache. Snapshot cada 30 min.
// - Assets locales (bundle, chunks, iconos, geo.json, logo, manifest):
//   STALE-WHILE-REVALIDATE (E5, v335+). Sirve del cache inmediato para
//   arranque rapido + fetch en background para tener version fresca al
//   proximo load. Resuelve el mismatch shell/chunk cuando el user tiene
//   una version cacheada y otra recien deployada.
// - CDNs (firebase, leaflet, sheetjs, jszip, openstreetmap tiles): no
//   interceptamos, van directo a la red.
//
// Post-E3 (v333+): STATIC_ASSETS incluye ./chunks/*.js explicitamente. Los
// chunks lazy nuevos DEBEN agregarse aca ademas de en build.js LAZY_CHUNKS +
// src/main.js installChunkStubs (regla CLAUDE.md #18 nueva - ver bottom).
//
// Cuando se cambie la version, bumpear CACHE_VERSION para invalidar cache viejo.
// El activate event borra caches con nombres distintos al vigente.

const CACHE_VERSION = 'v1736';
const STATIC_CACHE = 'shimano-static-' + CACHE_VERSION;
const HTML_CACHE = 'shimano-html-' + CACHE_VERSION;

const STATIC_ASSETS = [
  './manifest.json',
  './icon-180-v3.png',
  './icon-192-v3.png',
  './icon-512-v3.png',
  './icon-512-maskable-v3.png',
  './Shimano-Logo.png',
  './login-bg.jpg',
  // v323+: geometrias del mapa. Se descargan al instalar el SW para que el
  // proximo arranque tenga el mapa completo sin esperar a la red.
  './geo.json',
  // v325+: bundle de módulos ES (funciones puras + sentry + sap-client).
  // index.html tiene <script src="./app.bundle.js"> blocking; sin este
  // asset cacheado, offline no arranca.
  './app.bundle.js',
  // v678+ (2026-08-26): apple-design CSS extraido de index.html a archivo
  // aparte. Cargado como <link rel="stylesheet"> blocking despues del <style>
  // legacy. Cachearlo garantiza offline con estilos apple-design intactos.
  './styles/tipografia.css',
  './fonts/inter-latin.woff2',
  './fonts/inter-latin-italic.woff2',
  './styles/apple-design.css',
  './styles/apple-global.css',
  './styles/mobile.css',
  './styles/validar-backorder.css',
  // v333+ (E3 code splitting): chunks lazy cargados on-demand por
  // window.loadChunk(name). Cachearlos aquí garantiza offline funcional
  // para exports + admin panel después de la primera apertura online.
  './chunks/exports-core.js',
  './chunks/exports-advanced.js',
  // v1505 (2026-10-28): Reparto Excel export + import (admin/gerente).
  './chunks/exports-reparto.js',
  './chunks/admin-users.js',
  './chunks/meli.js',
  // v422+ (2026-08-06): modal FORECAST admin-only (Mariano). Snapshot BQ
  // sku_ventas_snapshot + Sales Plan uploaded + politica inventario.
  './chunks/forecast.js',
  // v810 (2026-09-04) Loop iter 7: PANEL DE CONTROL admin-only (Mariano).
  // Health + KPIs + Sentry + GH Actions detail. 939 LOC on-demand.
  './chunks/panel-control.js',
  // v1529 (2026-10-29): Dashboard de Ventas (admin/gerente/vendedor).
  './chunks/dashboard-ventas.js',
  './chunks/pedidos-del-mes.js',
  './chunks/pedidos-recomendados.js',
  './chunks/plan-demanda.js',
  './chunks/plan-demanda-boton.js',
  // v1283 (2026-10-20): reemplazo seguimiento → cartera-vendor.
  // Dashboard de analisis de cartera por vendedor (6 KPIs + tabla filtrable).
  // Lee cartera_vendor/{vendorKey} Firestore (snapshot nightly 04:00 ART).
  './chunks/cartera-react.js',
  './chunks/cartera-vendor.js',
  // v1178 (2026-10-07) Perf C1: NOTIFICACIONES panel + Alta Clientes.
  // 73 KB raw on-demand. Default landing tab para admin/vendedor (stub dispara
  // chunk load al abrir el pane; listener Firestore sigue en inline). Cachearlo
  // aqui garantiza offline funcional post-primera-apertura.
  './chunks/notificaciones.js',
];

// React (pantallas nuevas). NO se baja al instalar (serian ~70 KB para todos, se
// use o no): se guarda la primera vez que se abre una de esas pantallas. Va en un
// cache propio que no se borra al cambiar la version de la app, porque el archivo
// solo cambia de contenido si cambia de nombre. Si falta, se abre la pantalla vieja.
const REACT_CHUNK = './chunks/react-19-3-1.js';
const REACT_CACHE = 'shimano-react-19-3-1';

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then(cache => cache.addAll(STATIC_ASSETS).catch(()=>{}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k !== STATIC_CACHE && k !== HTML_CACHE && k !== REACT_CACHE).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // No interceptar nada fuera del origin (firebase, leaflet, sheetjs, openstreetmap tiles, etc.)
  if (url.origin !== self.location.origin) return;

  // CRITICO: NO interceptar URLs con callbacks OAuth de Firebase Auth.
  // Cuando el usuario vuelve del redirect de Google, la URL trae parametros
  // como ?state=...&code=...&authuser=...&apiKey=...&storagerelay=...
  // Si el SW devuelve el HTML cacheado en vez de dejar pasar la URL, Firebase
  // Auth no procesa el callback y el usuario queda en loop de login.
  const search = url.search || '';
  const isAuthCallback = (
    search.indexOf('state=') >= 0 ||
    search.indexOf('apiKey=') >= 0 ||
    search.indexOf('authuser=') >= 0 ||
    search.indexOf('storagerelay=') >= 0 ||
    search.indexOf('mode=signIn') >= 0 ||
    url.pathname.indexOf('__/auth/') >= 0
  );
  if (isAuthCallback) return; // dejar pasar a la red directo, sin tocar

  // stock.json: SIEMPRE network-first (sin cache). Es un snapshot que se
  // actualiza cada 30 min en el repo via GitHub Actions y la app necesita
  // siempre la version mas fresca para mostrar stock real.
  if (url.pathname.endsWith('/stock.json')) {
    event.respondWith(
      fetch(req, {cache: 'no-store'}).catch(() => caches.match(req))
    );
    return;
  }

  // HTML / root: network-first con fallback a cache
  const isHtml = req.mode === 'navigate'
    || req.destination === 'document'
    || url.pathname.endsWith('/')
    || url.pathname.endsWith('/index.html');

  if (isHtml) {
    event.respondWith(
      fetch(req)
        .then(resp => {
          // v680 DEFENSIVE: solo cachear si es realmente HTML. Un race
          // condition o CDN mal configurado puede devolver text/css en
          // una request navigate -> sin este check el cache guarda
          // basura y el proximo load muestra CSS renderizado como texto
          // en la pantalla (bug reportado por Mariano 2026-08-26).
          const ct = (resp.headers.get('content-type') || '').toLowerCase();
          if (resp.ok && (ct.includes('text/html') || ct === '')) {
            const respClone = resp.clone();
            caches.open(HTML_CACHE).then(c => c.put(req, respClone)).catch(()=>{});
          }
          return resp;
        })
        .catch(() => caches.match(req).then(c => {
          // v680 DEFENSIVE: validar que el cached response sea HTML antes
          // de servirlo. Si el cache tiene basura (CSS/JS guardado como
          // HTML por bug previo), ignorar y devolver el fallback fijo.
          if (c) {
            const ct = (c.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html') || ct === '') return c;
            console.warn('[sw] HTML cache corrupted (ct=' + ct + '), fallback');
          }
          return caches.match('./index.html');
        }))
    );
    return;
  }

  // React: si ya esta guardado no se vuelve a pedir nunca.
  if (url.href === new URL(REACT_CHUNK, self.location.href).href) {
    event.respondWith(
      caches.open(REACT_CACHE).then(cache =>
        cache.match(req).then(cached => cached || fetch(req).then(resp => {
          // Solo JavaScript: lo que se guarda aca queda.
          const tipo = (resp && resp.headers.get('content-type')) || '';
          if (resp && resp.status === 200 && tipo.includes('javascript')) cache.put(req, resp.clone()).catch(()=>{});
          return resp;
        }))
      )
    );
    return;
  }

  // Assets locales: STALE-WHILE-REVALIDATE (E5, v335+).
  // 1. Si hay cached: servir INMEDIATO (fast path, arranque rapido offline).
  // 2. En paralelo: fetch a la red y actualizar cache (background update).
  //    Proximo load ya sirve la version fresca.
  // 3. Si NO hay cached: esperar network (primer load o cache invalidado).
  // 4. Si network falla y NO habia cached: propagar error (nada que servir).
  event.respondWith(
    caches.open(STATIC_CACHE).then(cache =>
      cache.match(req).then(cached => {
        const netFetch = fetch(req).then(resp => {
          if (resp && resp.status === 200) {
            cache.put(req, resp.clone()).catch(()=>{});
          }
          return resp;
        }).catch(() => cached); // network fail → fallback a cached (undefined si no habia)
        // Fast path: si hay cached, retornarlo inmediato y dejar netFetch corriendo.
        // Si no hay cached, esperar netFetch (primer request post-install).
        return cached || netFetch;
      })
    )
  );
});
