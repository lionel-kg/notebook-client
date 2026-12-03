/*
 * Service worker « Notre album » : l'application et les albums déjà ouverts restent disponibles sans réseau.
 *
 * - pages HTML : réseau d'abord, copie de l'appareil si pas de réseau (ou réseau trop lent) ;
 * - code et polices (/_next/static, fichiers versionnés) : copie de l'appareil d'abord ;
 * - photos et stickers (jamais modifiés une fois envoyés) : copie de l'appareil d'abord ;
 * - réponses de l'API en lecture (albums, compte…) : réseau d'abord, copie si pas de réseau.
 *   Une requête avec l'en-tête X-Fresh n'utilise jamais la copie (rattrapage après coupure, historique).
 *   Une réponse venant de la copie porte l'en-tête X-From-Cache: 1.
 *
 * Les modifications faites hors ligne ne passent pas par ici : l'application les garde dans IndexedDB
 * (voir lib/offline.ts) et les envoie au retour du réseau.
 */

const STATIC = 'static-v1';
const PAGES = 'pages-v1';
const API = 'api-v1'; // aussi vidé à la déconnexion (lib/offline.ts)
const MEDIA = 'media-v1';
const KEEP = [STATIC, PAGES, API, MEDIA];

/** Au-delà, les plus anciennes entrées sont retirées */
const LIMITS = { [STATIC]: 400, [PAGES]: 60, [API]: 200, [MEDIA]: 1500 };
/** Réseau trop lent : on sert la copie de l'appareil (et le réseau met la copie à jour en arrière-plan) */
const NETWORK_TIMEOUT_MS = 6000;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !KEEP.includes(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

let puts = 0;
async function trim(name) {
  const max = LIMITS[name];
  if (!max) return;
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function store(name, request, response) {
  if (!response || !response.ok || response.type !== 'basic') return;
  try {
    const cache = await caches.open(name);
    await cache.put(request, response);
    if (++puts % 25 === 0) await trim(name);
  } catch {
    // espace plein : tant pis pour cette copie
  }
}

function withHeader(response, name, value) {
  const headers = new Headers(response.headers);
  headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Copie de l'appareil d'abord (fichiers qui ne changent jamais) */
async function cacheFirst(event, name) {
  const cached = await caches.match(event.request, { cacheName: name, ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(event.request);
  event.waitUntil(store(name, event.request, response.clone()));
  return response;
}

/** Réseau d'abord ; sans réseau (ou trop lent), la dernière copie gardée */
async function networkFirst(event, name, { ignoreSearch = false, fallback } = {}) {
  const request = event.request;
  const network = fetch(request).then((response) => {
    event.waitUntil(store(name, request, response.clone()));
    return response;
  });
  const cachedCopy = () => caches.match(request, { cacheName: name, ignoreSearch, ignoreVary: true });
  try {
    const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), NETWORK_TIMEOUT_MS));
    const winner = await Promise.race([network, timeout]);
    if (winner !== 'timeout') return winner;
    const cached = await cachedCopy();
    if (cached) {
      event.waitUntil(network.catch(() => undefined));
      return withHeader(cached, 'X-From-Cache', '1');
    }
    return await network;
  } catch {
    const cached = await cachedCopy();
    if (cached) return withHeader(cached, 'X-From-Cache', '1');
    return fallback ? fallback() : Response.error();
  }
}

const offlineJson = () =>
  new Response(JSON.stringify({ error: 'Pas de connexion' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'X-Offline': '1' },
  });

const offlinePage = () =>
  new Response(
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hors ligne · Notre album</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#2b3340;color:#f6efe2;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
  main{max-width:420px}
  h1{font:400 32px Georgia,serif;margin:0 0 8px}
  p{color:#c9cfd8;margin:0 0 20px}
  a,button{display:inline-block;min-height:44px;padding:0 20px;border:0;border-radius:22px;background:#f6efe2;color:#2b2b2b;font:600 15px system-ui,sans-serif;text-decoration:none;line-height:44px;cursor:pointer;margin:4px}
</style></head><body><main>
<h1>Pas de connexion</h1>
<p>Cette page n'a pas encore été ouverte sur cet appareil. Les albums que tu as déjà ouverts restent disponibles hors ligne.</p>
<button onclick="location.reload()">Réessayer</button><a href="/">Galerie</a>
</main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  // Temps réel et téléchargements partiels : pas de copie
  if (path.startsWith('/api/ws') || request.headers.has('range')) return;

  // Photos et stickers personnalisés : un identifiant = une image, jamais modifiée
  if (/^\/api\/photos\/[^/]+$/.test(path) || /^\/api\/stickers\/[^/]+\/image$/.test(path)) {
    event.respondWith(cacheFirst(event, MEDIA));
    return;
  }

  // Réponses de l'API en lecture
  if (path.startsWith('/api/')) {
    if (request.headers.get('x-fresh') === '1') return;
    event.respondWith(networkFirst(event, API, { fallback: offlineJson }));
    return;
  }

  // Code, styles et polices versionnés par Next.js
  if (path.startsWith('/_next/static/')) {
    event.respondWith(cacheFirst(event, STATIC));
    return;
  }

  // Données de navigation de Next.js : sans réseau, Next.js recharge la page entière (servie ci-dessous)
  if (request.headers.get('rsc') === '1' || url.searchParams.has('_rsc')) return;

  // Pages
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(event, PAGES, { ignoreSearch: true, fallback: offlinePage }));
    return;
  }

  // Le reste (icône, manifeste…)
  if (path.startsWith('/_next/') || path === '/sw.js') return;
  event.respondWith(networkFirst(event, STATIC));
});
