// The site-wide forced refresh, loaded when its button is pressed. An ordinary reload shows the copy the
// Service Worker kept, so a new release needs two visits. This downloads the current page and all of its
// files first, replaces that copy, and only then lets the caller reload. Until everything has arrived and
// been verified nothing is changed, so a failed attempt leaves a page that still works.
const cacheName = "ip0-shell"; // Same as sw.js.
const timeoutMs = 20000;

const assetPattern = /\b(?:href|src)="(\.\/assets\/[a-z-]+\.([0-9a-f]{10})\.(?:js|css))"/g;

// The page's own files as { url: hash }, or null for a page that arrived incomplete.
export function filesOf(html, home) {
  const files = new Map([...html.matchAll(assetPattern)].map(([, path, hash]) => [new URL(path, home).href, hash]));
  const names = [...files.keys()].map((url) => url.split("/").at(-1));
  const complete = /<main\b/i.test(html) && /<\/body>\s*<\/html>/i.test(html)
    && ["app.", "style."].every((stem) => names.some((name) => name.startsWith(stem)));
  return complete ? files : null;
}

// Which release a page belongs to: its entry script and style sheet.
export const releaseOf = (urls) => [...urls].filter((url) => /\/(?:app|style)\.[0-9a-f]{10}\.(?:js|css)$/.test(url)).sort().join(" ");

async function matches(response, hash, crypto) {
  if (!crypto?.subtle) return true; // Only on a plain-http preview, where there is no cached copy either.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer()));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("").startsWith(hash);
}

// Resolves with the release the reloaded page should show. Rejects when it could not be downloaded.
export async function refreshSite({ home, fetch, caches, crypto, serviceWorker, limitMs = timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  // "reload" skips the HTTP cache and replaces what it holds.
  const download = async (url) => {
    const response = await fetch(url, { cache: "reload", signal: controller.signal });
    if (!response.ok || response.redirected) throw new Error(`HTTP ${response.status}`);
    return response;
  };
  try {
    const page = await download(home);
    const files = filesOf(await page.clone().text(), home);
    if (!files) throw new Error("incomplete page");
    const assets = await Promise.all([...files].map(async ([url, hash]) => {
      const response = await download(url);
      if (!await matches(response, hash, crypto)) throw new Error("wrong content");
      return [url, response];
    }));
    // Without a Service Worker the reload goes to the network by itself.
    const registration = await Promise.resolve(serviceWorker?.getRegistration()).catch(() => undefined);
    if (registration) {
      await replaceCopy(caches, home, page, assets, download);
      registration.update().catch(() => undefined);
    }
    return releaseOf(files.keys());
  } finally {
    clearTimeout(timer);
  }
}

async function replaceCopy(caches, home, page, assets, download) {
  try {
    const cache = await caches.open(cacheName);
    // The flag font has no hash in its name. It is only kept where it was needed, and never worth failing for.
    const fonts = (await cache.keys()).map(({ url }) => url).filter((url) => new URL(url).pathname.startsWith("/fonts/"));
    await Promise.all(fonts.map((url) => download(url).then((response) => cache.put(url, response)).catch(() => undefined)));
    // The page goes last: it must never point at files that are not stored. sw.js drops old files later.
    for (const [url, response] of assets) await cache.put(url, response);
    await cache.put(home, page);
  } catch {
    // Storage is full or unavailable. Drop the old page, so that the reload asks the network.
    await caches.open(cacheName).then((cache) => cache.delete(home)).catch(() => undefined);
  }
}
