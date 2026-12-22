/* Complete static package only. Imported sources and library data never enter this cache.
   v35: BUILD_LABEL matches Tools/Build-Label.json. prepare_package.py stamps BUILD_ID with the package id, so these bytes change in every build.
   The package id is computed over the asset list, which excludes sw.js (it embeds the id). sw.js is verified by manifest.serviceWorker.sha256.
   Update policy: no automatic skipWaiting. A new worker installs and waits while an older worker controls open pages.
   Every activation path (enumerated; no others exist in this file or app.js):
   (1) SKIP_WAITING: sent only by app.js reloadToActivate, from the user's Reload now control.
   (2) ACTIVATE_IF_ALONE: sent at page open (app.js activateWaitingIfAlone) when a waiting worker exists; skipWaiting runs only when this worker sees
       one window of the origin, so no other open page is switched under. Any second window or tab of the origin, controlled or not, blocks it;
       then only the Reload now control in (1) activates the worker. The sole-window case is required by the pinned offline-update QA, which closes
       its page, reopens the app and expects the waiting worker to become active without a tap.
   (3) First install with no controlling worker: the browser activates without a message; clients.claim runs on activate.
   clients.claim runs on every activate. */
const BUILD_LABEL = 'v35';
const BUILD_ID = '07b4d5cb2e3165af'; // placeholder in source; prepare_package.py stamps the staged copy only
// v34h: the package this worker installs and serves is named by its registration URL (sw.js?v=<package id>). The page always registers that URL for the manifest it has just read, and install refuses any manifest whose version differs, so the cache generation is always the one whose every file was hash-checked. BUILD_ID remains the stamped label of these bytes and the fallback when no v parameter is given.
const PACKAGE_ID = new URL(self.location.href).searchParams.get('v') || BUILD_ID;
const BASE = new URL('./', self.location.href);
const PREFIX = 'raga-practice-'+encodeURIComponent(BASE.pathname)+'-';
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
  if (PACKAGE_ID !== packageInfo.version) throw new Error('Package changed during download; retry the latest version.');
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
    // Deliberately no skipWaiting here. An active older worker keeps serving its own cache until the user accepts the reload.
  } catch (error) { await caches.delete(name); throw error; }
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim();
  // Purge every older cache of this app (same encoded-path prefix). The current generation is kept.
  for (const name of (await caches.keys()).filter(n => n.startsWith(PREFIX) && n !== PREFIX + PACKAGE_ID)) await caches.delete(name);
})()));
self.addEventListener('message', event => {
  const data = event.data;
  if (data?.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  // v34h: a page that has just opened (no running session) may activate this waiting worker only when it is the only window of this origin.
  if (data?.type === 'ACTIVATE_IF_ALONE') { event.waitUntil((async () => { const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); if (windows.length <= 1) self.skipWaiting(); })()); return; }
  if (data?.type === 'build-info' && event.ports?.[0]) event.ports[0].postMessage({ label: BUILD_LABEL, id: PACKAGE_ID });
});
async function offlineCache() {
  const owned = await caches.open(PREFIX + PACKAGE_ID);
  return await owned.match(new URL('offline-ready', BASE)) ? owned : null;
}
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== BASE.origin || !url.pathname.startsWith(BASE.pathname)) return;
  // Verification requests carry ?verify=<version>. That URL is never stored in the cache (only canonical URLs are), so it must reach the network.
  // The request cache mode is not used here: an ordinary offline request can arrive with cache 'reload' and must still be answered from the cache.
  if (url.searchParams.has('verify')) return;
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
