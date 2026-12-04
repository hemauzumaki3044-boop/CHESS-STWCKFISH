/* Stockfish 16 Bullet Assistant — Offline-First Service Worker */
const SHELL_CACHE = 'sf16-shell-v1';
const ENGINE_CACHE = 'sf16-engine-v1';
const FONT_CACHE = 'sf16-fonts-v1';

const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
  '/stockfish-worker.js',
  '/fallback-engine-worker.js',
];

const ENGINE_CDN_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com'];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const validCaches = new Set([SHELL_CACHE, ENGINE_CACHE, FONT_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => !validCaches.has(key)).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. Cache-First for Stockfish WASM / JS CDN engine files (huge speed boost + full offline play)
  if (ENGINE_CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(ENGINE_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const response = await fetch(req);
        if (response && (response.ok || response.type === 'opaque')) {
          cache.put(req, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // 2. Cache-First for Google Fonts
  if (FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(FONT_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const response = await fetch(req);
        if (response && (response.ok || response.type === 'opaque')) {
          cache.put(req, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // 3. Same-origin navigation & bundled app assets (chess.js, React UI, workers)
  if (url.origin === self.location.origin) {
    // Navigation requests: Network-First with cached app shell fallback
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req)
          .then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy)).catch(() => {});
            }
            return response;
          })
          .catch(async () => {
            const cached = await caches.match('/index.html');
            return cached || caches.match('/');
          })
      );
      return;
    }

    // Static assets (JS/CSS/SVG/PNG/Workers): Stale-While-Revalidate
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((response) => {
            if (response && response.ok) {
              cache.put(req, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);

        return cached || (await networkPromise) || new Response('', { status: 504 });
      })
    );
  }
});
