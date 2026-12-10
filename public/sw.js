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

async function verified(response, url) {
  if (!response?.ok || response.redirected || response.type !== "basic") return false;
  const expected = resourceHash(new URL(url));
  if (!expected) return false;
  const bytes = await response.clone().arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return hash.startsWith(expected);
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
    const page = await fetch(HOME, { cache: "no-cache", signal: controller.signal });
    if (!page.ok || page.redirected || page.type !== "basic") return;
    const assets = assetsOf(await page.clone().text());
    if (!assets.length) return;
    const cache = await caches.open(CACHE);
    const previous = await cache.match(HOME);
    const previousAssets = previous ? assetsOf(await previous.text()) : [];
    const pending = await Promise.all(assets.map(async (url) => {
      if (await verified(await cache.match(url), url)) return null;
      const file = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!await verified(file, url)) throw new Error("Incorrect shell asset: " + url);
      return [url, file];
    }));
    // Publish the page last, only after its complete, validated asset set is stored. If
    // any download or write fails, leave the previous page and its assets untouched.
    for (const entry of pending) if (entry) await cache.put(...entry);
    await cache.put(HOME, page);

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

async function home(request) {
  const cache = await caches.open(CACHE);
  return await cache.match(HOME) ?? fetch(request);
}

async function versionedFile(request) {
  const url = request.url;
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (await verified(cached, url)) return cached;
  const response = await fetch(request, { cache: "no-store" });
  if (await verified(response, url)) return response;
  // A legacy query URL can resolve to new bytes after a deploy. Never serve those
  // bytes under the older cache key; the next navigation can use the fresh shell.
  return new Response(null, { status: 503, statusText: "Shell asset version unavailable" });
}

async function font(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    await cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (url.href === HOME) {
      event.respondWith(home(request));
      event.waitUntil(queueRefresh());
    }
    return;
  }
  if (resourceHash(url)) event.respondWith(versionedFile(request));
  else if (url.pathname.startsWith("/fonts/") && !url.search) event.respondWith(font(request));
});
