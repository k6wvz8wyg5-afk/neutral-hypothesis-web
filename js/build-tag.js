// Visible build label. Single source: Support/.../OfflineWebApp/Tools/Build-Label.json. prepare_package.py refuses to pack unless this
// literal, the index.html footer and the sw.js BUILD_LABEL carry the same label (v35).
// The short id is the first 8 hex of the package id. The id comes from the service worker that controls this page (the cache generation
// that serves its JS and CSS), never from a fresh manifest fetch. A fresh manifest is used only to detect a newer package.
// If the page label, the worker label/id and the fresh manifest disagree, the badge shows a pending state, never a mixed label and id.
// States (H1, 2026-12-21). Every state renders either `<label> · <8 hex>` (kind 'current') or one of the three defined suffixes:
//   pending        an offline package is registered but this page is not controlled by it; a reload can make it controlled (or the worker differs).
//   not-downloaded no offline package is registered for this app; a reload cannot change that (the user must tap Download for offline).
//   unsupported    the browser has no service-worker API (or it is unusable); no offline package can exist in this browser.
export const BUILD_LABEL = 'v35';
const PACKAGE_ID = /^[0-9a-f]{16}$/;
export const PENDING_TEXT = 'update pending – reload';
export const NOT_DOWNLOADED_TEXT = 'offline not downloaded';
export const UNSUPPORTED_TEXT = 'offline not available in this browser';

export function buildTagText(manifestVersion) {
  return typeof manifestVersion === 'string' && PACKAGE_ID.test(manifestVersion) ? `${BUILD_LABEL} · ${manifestVersion.slice(0, 8)}` : BUILD_LABEL;
}

// Pure decision used by mountBuildTag and by the tests.
// controlled: the page has a controlling service worker. worker: {label, id} reported by that worker, or null when it did not answer.
// supported: the service-worker API exists in this context. registered: an offline package is registered for this app's scope.
// supported and registered default to true so that the controlled/pending decisions depend only on the arguments given.
export function badgeState({ pageLabel = BUILD_LABEL, controlled = false, worker = null, manifestVersion = null, supported = true, registered = true } = {}) {
  if (!supported) return { text: `${pageLabel} · ${UNSUPPORTED_TEXT}`, pending: false, kind: 'unsupported' };
  // Uncontrolled page: no worker has reported this page's package, so no id is shown.
  if (!controlled) {
    if (!registered) return { text: `${pageLabel} · ${NOT_DOWNLOADED_TEXT}`, pending: false, kind: 'not-downloaded' };
    return { text: `${pageLabel} · ${PENDING_TEXT}`, pending: true, kind: 'pending' };
  }
  if (!worker || typeof worker.label !== 'string' || !PACKAGE_ID.test(worker.id ?? '')) return { text: `${pageLabel} · ${PENDING_TEXT}`, pending: true, kind: 'pending' };
  if (worker.label !== pageLabel) return { text: `${pageLabel} · ${PENDING_TEXT}`, pending: true, kind: 'pending' };
  if (manifestVersion !== null && manifestVersion !== worker.id) return { text: `${pageLabel} · ${PENDING_TEXT}`, pending: true, kind: 'pending' };
  return { text: `${pageLabel} · ${worker.id.slice(0, 8)}`, pending: false, kind: 'current' };
}

// Asks a service worker for its build label and id over a MessageChannel. Resolves null when it does not answer in time.
export function queryWorkerBuild(worker, timeoutMs = 1500) {
  return new Promise(resolve => {
    if (!worker || typeof MessageChannel !== 'function') { resolve(null); return; }
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, timeoutMs);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close();
      const data = event.data;
      resolve(data && typeof data.label === 'string' && PACKAGE_ID.test(data.id ?? '') ? { label: data.label, id: data.id } : null);
    };
    try { worker.postMessage({ type: 'build-info' }, [channel.port2]); } catch { clearTimeout(timer); channel.port1.close(); resolve(null); }
  });
}

// Sets the text of #build-tag in the static page shell. Reads asset-manifest.json once (no-store) and asks the controlling worker.
// Support is decided from the service-worker object and its registration for the app scope (a throwing getRegistration counts as unsupported).
export async function mountBuildTag(doc = globalThis.document, fetchImpl = globalThis.fetch, manifestURL = new URL('../asset-manifest.json', import.meta.url), serviceWorker = globalThis.navigator?.serviceWorker) {
  const element = doc?.querySelector?.('#build-tag');
  if (!element) return buildTagText(null);
  let manifestVersion = null;
  try {
    const response = await fetchImpl(manifestURL, { cache: 'no-store' });
    if (response.ok) manifestVersion = (await response.json())?.version ?? null;
  } catch { manifestVersion = null; }
  let supported = Boolean(serviceWorker);
  let registered = false;
  if (supported) {
    try { registered = Boolean(await serviceWorker.getRegistration(new URL('../', import.meta.url))); } catch { supported = false; }
  }
  const controller = supported ? serviceWorker?.controller ?? null : null;
  const worker = controller ? await queryWorkerBuild(controller) : null;
  const state = badgeState({ pageLabel: BUILD_LABEL, controlled: Boolean(controller), worker, manifestVersion, supported, registered });
  element.textContent = state.text;
  if (element.dataset) element.dataset.buildState = state.kind;
  return state.text;
}
