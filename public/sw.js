// Keep the last complete home page and its exact JS/CSS versions for repeat visits.
// No third-party probe traffic is intercepted.
const CACHE = "ip0-shell";
const HOME = new URL("/", self.location.origin).href;
const refreshTimeoutMs = 15000;
let refreshTail = Promise.resolve();

function resourceHash(url) {
  if (url.origin !== self.location.origin || !/\.(?:js|css)$/.test(url.pathname)) return null;
  const fingerprint = url.pathname.match(/\.([a-f0-9]{10,64})\.(?:js|css)$/)?.[1];
  if (fingerprint && (!url.search || /^\?retry=[1-9]\d*$/.test(url.search))) return fingerprint;
  // Deployed pages can outlive their Service Worker. Support their old query-based URLs.
  return url.search.match(/^\?v=([a-f0-9]{10,64})$/)?.[1] ?? null;
}

function assetsOf(html) {
  const matches = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)];
  return [...new Set(matches
    .map(([, value]) => new URL(value, HOME))
    .filter(resourceHash)
    .map((url) => url.href))];
}

// A valid preload can occur in a truncated HTTP 200. Never promote it to
// the offline home. Validate cached HTML too so earlier bad copies recover.
function completeShell(html) {
  return /<main\b/i.test(html) && /<\/body>\s*<\/html>/i.test(html)
    && /<script [^>]*src="\.\/(?:assets\/app\.[a-f0-9]{10,64}\.js|app\.js\?v=[a-f0-9]{10,64})"/.test(html)
    && /href="\.\/(?:assets\/style\.[a-f0-9]{10,64}\.css|style\.css\?v=[a-f0-9]{10,64})"/.test(html);
}

async function verified(response, url) {
  if (!response?.ok || response.redirected || response.type !== "basic") return false;
  const expected = resourceHash(new URL(url));
  if (!expected) return false;
  const bytes = await response.clone().arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hash.startsWith(expected);
}

// File names carry their content hash, so the browser's HTTP cache can answer first. Bypass it
// only when those bytes don't match, e.g. a legacy ?v= URL that now serves a newer deployment.
async function fetchVerified(request, signal) {
  const url = typeof request === "string" ? request : request.url;
  const cached = await fetch(request, { signal });
  if (await verified(cached, url)) return cached;
  const fresh = await fetch(request, { cache: "no-store", signal });
  return await verified(fresh, url) ? fresh : null;
}

self.addEventListener("install", () => self.skipWaiting());

// Serialize from the origin fetch through cleanup, not merely the cache writes. A delayed
// response must complete before another revisit starts fetching the next deployment.
function queueRefresh() {
  refreshTail = refreshTail.then(refreshShell).catch(() => undefined);
  return refreshTail;
}

async function refreshShell() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), refreshTimeoutMs);
  try {
    const cache = await caches.open(CACHE);
    const kept = async () => (await cache.match(HOME))?.text() ?? "";
    const previousHTML = await kept();
    const page = await fetch(HOME, { cache: "no-cache", signal: controller.signal });
    if (!page.ok || page.redirected || page.type !== "basic") return;
    const html = await page.clone().text();
    if (!completeShell(html)) return;
    const assets = assetsOf(html);
    const previousAssets = completeShell(previousHTML) ? assetsOf(previousHTML) : [];
    const pending = await Promise.all(assets.map(async (url) => {
      if (await verified(await cache.match(url), url)) return null;
      const file = await fetchVerified(url, controller.signal);
      if (!file) throw new Error("Incorrect shell asset: " + url);
      return [url, file];
    }));
    // The page's forced refresh (refresh.js) stored a copy while this one was downloading. That one
    // was asked for later, so this download must not replace it or remove its files.
    if (await kept() !== previousHTML) return;
    // Publish the page last, only after its complete, validated asset set is stored. If
    // any download or write fails, leave the previous page and its assets untouched.
    for (const entry of pending) if (entry) await cache.put(...entry);
    if (previousHTML !== html) await cache.put(HOME, page);
    // A → B → B is still two releases. Rotate only when assets change.
    if (previousAssets.length === assets.length && assets.every(url => previousAssets.includes(url))) return;

    // Keep the preceding deployment too: a tab might still be starting that version.
    const keep = new Set([HOME, ...assets, ...previousAssets]);
    for (const request of await cache.keys()) {
      if (!keep.has(request.url) && !new URL(request.url).pathname.startsWith("/fonts/")) await cache.delete(request);
    }
  } finally {
    clearTimeout(timeout);
  }
}

self.addEventListener("activate", (event) => event.waitUntil(queueRefresh()));

async function cachedResponse(key) {
  try {
    const cache = await caches.open(CACHE);
    const response = await cache.match(key);
    if (!response?.ok) return;
    if (key === HOME && !completeShell(await response.clone().text())) return;
    if (key !== HOME && resourceHash(new URL(key.url)) && !await verified(response, key.url)) return;
    return response;
  } catch {
    // Browser storage may be unavailable or an entry unreadable. Use the network.
    return undefined;
  }
}

async function home(request) {
  return await cachedResponse(HOME) ?? fetch(request);
}

async function versionedFile(request) {
  const url = request.url;
  const cached = await cachedResponse(request);
  if (cached) return cached;
  const response = await fetchVerified(request);
  if (response) {
    // Keep on-demand modules (the speed test) too, so a later visit doesn't download them again.
    if (!new URL(url).search) {
      try {
        const cache = await caches.open(CACHE);
        await cache.put(url, response.clone());
      } catch { /* A cache write must not block an online response. */ }
    }
    return response;
  }
  // A legacy query URL can resolve to new bytes after a deploy. Never serve those
  // bytes under the older cache key; the next navigation can use the fresh shell.
  return new Response(null, { status: 503, statusText: "Shell asset version unavailable" });
}

async function font(request) {
  const cached = await cachedResponse(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    try {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    } catch { /* A font cache write must not block an online response. */ }
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    // The page's own links (the overview on phones) leave a #fragment in the address, which a reload sends along.
    if (url.origin + url.pathname + url.search === HOME) {
      event.respondWith(home(request));
      event.waitUntil(queueRefresh());
    }
    return;
  }
  if (resourceHash(url)) event.respondWith(versionedFile(request));
  else if (url.pathname.startsWith("/fonts/") && !url.search) event.respondWith(font(request));
});
