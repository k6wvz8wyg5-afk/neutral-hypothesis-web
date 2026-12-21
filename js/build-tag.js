// v32e visible build label; v33g moves the label to v33 through this single constant. The short id is the first 8 hex characters of the
// package version in asset-manifest.json (prepare_package.py derives it as the first 16 hex of the SHA-256 of the serialized manifest).
// Falls back to BUILD_LABEL alone when the manifest cannot be read (for example, before the first offline package exists).
export const BUILD_LABEL = 'v33';
const PACKAGE_ID = /^[0-9a-f]{16}$/;

export function buildTagText(manifestVersion) {
  return typeof manifestVersion === 'string' && PACKAGE_ID.test(manifestVersion) ? `${BUILD_LABEL} · ${manifestVersion.slice(0, 8)}` : BUILD_LABEL;
}

// Sets the text of #build-tag in the static page shell. Read-only: one fetch of asset-manifest.json, never throws.
export async function mountBuildTag(doc = globalThis.document, fetchImpl = globalThis.fetch, manifestURL = new URL('../asset-manifest.json', import.meta.url)) {
  const element = doc?.querySelector?.('#build-tag');
  if (!element) return buildTagText(null);
  let version = null;
  try {
    const response = await fetchImpl(manifestURL, { cache: 'no-store' });
    if (response.ok) version = (await response.json())?.version ?? null;
  } catch { version = null; }
  const text = buildTagText(version);
  element.textContent = text;
  return text;
}
