// SumiChess service worker: makes repeat visits instant and lets the vs-machine mode work offline.
// - vendor/ (three.js, net libs) never changes between deploys of the same version → cache-first.
// - everything else → network-first with a short timeout, falling back to the cached copy,
//   so a new deploy is picked up on the next visit and a flaky connection never blocks the game.
const CACHE = 'sumichess-v1';
const TIMEOUT_MS = 3000;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function put(request, response) {
  if (response && response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function cacheFirst(request) {
  const hit = await caches.match(request);
  return hit || put(request, await fetch(request));
}

async function networkFirst(request) {
  const cached = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
  const network = fetch(request).then((res) => put(request, res));
  if (!cached) return network;
  network.catch(() => {});
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS));
  const fresh = await Promise.race([network.catch(() => null), timeout]);
  return fresh && fresh.ok ? fresh : cached;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(url.pathname.includes('/vendor/') ? cacheFirst(request) : networkFirst(request));
});
