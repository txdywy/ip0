// Keeps a copy of the home page and its versioned files, so a repeat visit paints at once
// instead of waiting for DNS, the TLS handshake and the first byte. The copy is refreshed in
// the background on every visit and is used from the next visit on.
// Requests to other sites (every probe) are never touched.

const CACHE = "ip0-shell";
const HOME = new URL("/", self.location.origin).href;
const versioned = /(?:href|src)="\.\/([^"?]+\?v=[0-9a-f]+)"/g;

self.addEventListener("install", () => self.skipWaiting());

// Store the page only after every file it references is stored, so a cached page always
// comes with matching scripts and styles.
async function refreshShell(response) {
  const page = response ?? await fetch(HOME, { cache: "no-cache" });
  if (!page.ok || page.redirected || page.type !== "basic") return;
  const html = await page.clone().text();
  const cache = await caches.open(CACHE);
  const assetsOf = (text) => [...text.matchAll(versioned)].map((match) => new URL(match[1], HOME).href);
  const assets = assetsOf(html);
  // A page served from the cache during this visit may still be loading the previous
  // version's files, so those stay until the refresh after this one.
  const previous = await cache.match(HOME);
  const previousAssets = previous ? assetsOf(await previous.text()) : [];
  await Promise.all(assets.map(async (url) => {
    if (await cache.match(url)) return;
    const file = await fetch(url);
    if (!file.ok) throw new Error("could not cache " + url);
    await cache.put(url, file);
  }));
  await cache.put(HOME, page);
  const keep = new Set([HOME, ...assets, ...previousAssets]);
  for (const request of await cache.keys()) {
    if (!keep.has(request.url) && !new URL(request.url).pathname.startsWith("/fonts/")) await cache.delete(request);
  }
}

self.addEventListener("activate", (event) => event.waitUntil(refreshShell().catch(() => undefined)));

async function home(event) {
  const cached = await caches.match(HOME);
  if (cached) {
    event.waitUntil(refreshShell().catch(() => undefined));
    return cached;
  }
  const response = await fetch(event.request);
  event.waitUntil(refreshShell(response.clone()).catch(() => undefined));
  return response;
}

async function file(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (url.href === HOME) event.respondWith(home(event));
    return;
  }
  if (url.searchParams.has("v") || url.pathname.startsWith("/fonts/")) event.respondWith(file(request));
});
