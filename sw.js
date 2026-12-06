/* Complete static package only. Imported sources and library data never enter this cache. */
const BASE = new URL('./', self.location.href);
const PREFIX = 'raga-practice-'+encodeURIComponent(BASE.pathname)+'-';
const OWN_VERSION = new URL(self.location.href).searchParams.get('v');
async function digest(buffer) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function manifest() {
  const response = await fetch(new URL('asset-manifest.json', BASE), { cache: 'no-store' });
  if (!response.ok) throw new Error('Offline manifest unavailable.');
  const result = await response.json();
  if (!/^[a-f0-9]{16}$/.test(result.version) || !Array.isArray(result.assets) || !result.assets.length || result.assets.length > 1000) throw new Error('Invalid offline manifest.');
  const seen = new Set();
  for (const asset of result.assets) {
    if (typeof asset.url !== 'string' || asset.url.startsWith('/') || asset.url.includes('..') || asset.url.includes(':') || seen.has(asset.url) || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Invalid offline asset.');
    seen.add(asset.url);
  }
  return result;
}
self.addEventListener('install', event => event.waitUntil((async () => {
  const packageInfo = await manifest(), name = PREFIX + packageInfo.version;
  if (OWN_VERSION !== packageInfo.version) throw new Error('Package changed during download; retry the latest version.');
  const cache = await caches.open(name);
  try {
    let downloaded = 0;
    for (const asset of packageInfo.assets) {
      const url = new URL(asset.url, BASE), response = await fetch(url, { cache: 'no-store' });
      if (!response.ok || response.type === 'opaque') throw new Error('Offline asset unavailable: ' + asset.url);
      const payload = await response.clone().arrayBuffer();
      if (payload.byteLength !== asset.bytes || await digest(payload) !== asset.sha256) throw new Error('Offline integrity mismatch: ' + asset.url);
      await cache.put(url, response); downloaded++;
      for (const client of await self.clients.matchAll({ includeUncontrolled: true })) client.postMessage({ type: 'download-progress', downloaded, total: packageInfo.assets.length });
    }
    await cache.put(new URL('asset-manifest.json', BASE), new Response(JSON.stringify(packageInfo), { headers: { 'content-type': 'application/json' } }));
    await cache.put(new URL('offline-ready', BASE), new Response(packageInfo.version));
    if (!self.registration.active) await self.skipWaiting();
  } catch (error) { await caches.delete(name); throw error; }
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim();
  // Normal updates activate only after old clients close; retain one rollback cache.
  const names=(await caches.keys()).filter(n=>n.startsWith(PREFIX)),old=names.filter(n=>n!==PREFIX+OWN_VERSION);
  for(const name of old.slice(0,-1))await caches.delete(name);
})()));
async function offlineCache() {
  if (OWN_VERSION) {
    const owned = await caches.open(PREFIX + OWN_VERSION);
    return await owned.match(new URL('offline-ready', BASE)) ? owned : null;
  }
  const names = (await caches.keys()).filter(n => n.startsWith(PREFIX));
  for (const name of names.reverse()) {
    const cache = await caches.open(name);
    if (await cache.match(new URL('offline-ready', BASE))) return cache;
  }
  return null;
}
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== BASE.origin || !url.pathname.startsWith(BASE.pathname)) return;
  event.respondWith((async () => {
    const cache = await offlineCache();
    if (url.pathname === new URL('asset-manifest.json', BASE).pathname || request.cache === 'no-store') {
      try { const fresh = await fetch(request, { cache: 'no-store' }); if (fresh.ok) return fresh; } catch {}
      return cache && await cache.match(url) || new Response('Offline asset unavailable', { status: 503 });
    }
    if (request.mode === 'navigate') {
      // App shell remains version-consistent with its offline modules.
      const exact=cache&&await cache.match(url);
      if(exact)return exact;
      const shell = cache && await cache.match(new URL('index.html', BASE));
      return shell || fetch(request);
    }
    const saved = cache && await cache.match(url);
    return saved || fetch(request);
  })());
});
