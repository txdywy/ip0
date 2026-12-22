import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://ip0.test";
const home = origin + "/";
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);
const script = (text) => "./assets/app." + hash(text) + ".js";
const legacy = (text) => "./app.js?v=" + hash(text);
const absolute = (path) => new URL(path, home).href;
const sheet = "./assets/style." + hash("body{}") + ".css";
const html = (...paths) => '<!doctype html><link href="' + sheet + '">' +
  paths.map((path) => '<script type="module" src="' + path + '"></script>').join("") +
  "<body><main></main></body></html>";

function basic(text, status = 200) {
  const response = new Response(text, { status });
  Object.defineProperty(response, "type", { value: "basic" });
  return response;
}

function worker(read, failure) {
  const handlers = new Map();
  const entries = new Map();
  const normalize = (request) => typeof request === "string" ? request : request.url;
  const cache = {
    async match(request) {
      if (failure === "match") throw new Error("cache unavailable");
      const entry = entries.get(normalize(request));
      return entry ? basic(entry.text, entry.status) : undefined;
    },
    async put(request, response) {
      entries.set(normalize(request), { text: await response.text(), status: response.status });
    },
    async keys() { return [...entries.keys()].map((url) => ({ url })); },
    async delete(request) { return entries.delete(request.url); },
  };
  const calls = [];
  const modes = [];
  runInNewContext(source, {
    URL, Response, crypto: webcrypto, AbortController, setTimeout, clearTimeout,
    self: { location: { origin }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => {
      if (failure === "open") throw new Error("storage unavailable");
      return cache;
    } },
    fetch(request, options = {}) {
      const url = normalize(request);
      calls.push(url);
      modes.push([url, options.cache ?? "default"]);
      if (url === absolute(sheet)) return Promise.resolve(basic("body{}"));
      return Promise.resolve(read(url));
    },
  });
  return {
    entries, calls, modes,
    activate() {
      let lifetime;
      handlers.get("activate")({ waitUntil: (promise) => { lifetime = promise; } });
      return lifetime;
    },
    request(url, mode = "cors") {
      let response, lifetime;
      handlers.get("fetch")({
        request: { url, mode, method: "GET" },
        respondWith: (promise) => { response = promise; },
        waitUntil: (promise) => { lifetime = promise; },
      });
      return { response, lifetime };
    },
  };
}

test("overlapping refresh events fetch and publish deployment snapshots in order", async () => {
  const first = "const revision = 1;";
  const second = "const revision = 2;";
  const third = "const revision = 3;";
  const names = [legacy(first), script(second), script(third)];
  let current = names[0];
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const w = worker(async (url) => {
    if (url === home) return basic(html(current));
    if (url === absolute(names[0])) return basic(first);
    if (url === absolute(names[1])) {
      blocked.resolve();
      await release.promise;
      return basic(second);
    }
    if (url === absolute(names[2])) return basic(third);
    throw new Error("Unexpected URL " + url);
  });
  await w.activate();
  current = names[1];
  const revisit = w.request(home, "navigate");
  assert.equal(await (await revisit.response).text(), html(names[0]));
  await blocked.promise;
  current = names[2];
  const next = w.request(home, "navigate");
  assert.equal(await (await next.response).text(), html(names[0]));
  assert.equal(w.calls.filter((url) => url === home).length, 2);
  release.resolve();
  await Promise.all([revisit.lifetime, next.lifetime]);
  assert.equal(w.entries.get(home).text, html(names[2]));
  assert.ok(w.entries.has(absolute(names[2])));
  assert.ok(w.entries.has(absolute(names[1])));
  assert.ok(!w.entries.has(absolute(names[0])));
});

test("an incomplete or inconsistent refresh leaves the previous offline snapshot intact", async () => {
  const old = "const revision = 1;";
  const fresh = "const revision = 2;";
  const next = "const other = 3;";
  const paths = [legacy(old), script(fresh), script(next)];
  let mode = "old";
  const w = worker((url) => {
    if (url === home) return basic(mode === "old" ? html(paths[0]) : html(...paths.slice(1)));
    if (url === absolute(paths[0])) return basic(old);
    if (url === absolute(paths[1])) return basic(mode === "new" ? fresh : old);
    if (url === absolute(paths[2])) return basic(next);
    throw new Error("Unexpected URL " + url);
  });
  await w.activate();
  mode = "mismatch";
  await w.request(home, "navigate").lifetime;
  assert.deepEqual([...w.entries.keys()], [absolute(sheet), absolute(paths[0]), home]);
  assert.equal(w.entries.get(home).text, html(paths[0]));
  mode = "new";
  await w.request(home, "navigate").lifetime;
  assert.equal(w.entries.get(home).text, html(...paths.slice(1)));
  assert.equal(w.entries.get(absolute(paths[1])).text, fresh);
  assert.equal(w.entries.get(absolute(paths[2])).text, next);
});

test("legacy URL never serves new content with the old fingerprint", async () => {
  const old = "const revision = 1;";
  const response = await worker(() => basic("const revision = 2;")).request(absolute(legacy(old))).response;
  assert.equal(response.status, 503);
});

test("a home address with a #fragment still opens from the shell cache", async () => {
  const code = "const revision = 1;";
  let online = true;
  const w = worker((url) => {
    if (!online) throw new Error("offline");
    return basic(url === home ? html(script(code)) : code);
  });
  await w.activate();
  online = false;
  const { response, lifetime } = w.request(home + "#domestic", "navigate");
  assert.equal(await (await response).text(), html(script(code)));
  await lifetime;
});

test("document params, probe iframe and external requests bypass the shell cache", () => {
  const w = worker(() => { throw new Error("Must not use network"); });
  for (const [url, mode] of [[home + "?v=0123456789", "navigate"], [home + "probe/", "navigate"], ["https://other.test/a.0123456789.js", "cors"]]) {
    assert.deepEqual(w.request(url, mode), { response: undefined, lifetime: undefined });
  }
  assert.deepEqual(w.calls, []);
});

test("a truncated 200 and repeated refreshes keep the last two distinct shells", async () => {
  const a = legacy("A"), b = script("B");
  let body = html(a);
  const w = worker((url) => url === home ? basic(body) : basic(url === absolute(a) ? "A" : "B"));
  await w.activate();
  body = html(b).split("<body>")[0];
  await w.request(home, "navigate").lifetime;
  assert.equal(w.entries.get(home).text, html(a));
  body = html(b);
  await w.request(home, "navigate").lifetime;
  await w.request(home, "navigate").lifetime;
  assert.ok(w.entries.has(absolute(a)));
  assert.equal(w.entries.get(home).text, body);
});

test("storage exceptions fall back to network and still verify script integrity", async () => {
  for (const failure of ["open", "match"]) {
    const w = worker(() => basic("online"), failure);
    const nav = w.request(home, "navigate");
    assert.equal(await (await nav.response).text(), "online");
    await nav.lifetime;
    for (const path of [script("online"), "./fonts/font.woff2"]) {
      assert.equal(await (await w.request(absolute(path)).response).text(), "online");
    }
    assert.equal((await w.request(absolute(script("wrong"))).response).status, 503);
  }
});

test("fingerprinted files come from the HTTP cache first and bypass it only on a hash mismatch", async () => {
  const current = "const revision = 1;";
  const path = script(current);
  let stale = true;
  const w = worker((url) => {
    if (url === home) return basic(html(path));
    if (url === absolute(path)) {
      const text = stale ? "corrupt" : current;
      stale = false;
      return basic(text);
    }
    throw new Error("Unexpected URL " + url);
  });
  await w.activate();
  assert.deepEqual(w.modes.filter(([url]) => url === absolute(path)).map(([, mode]) => mode), ["default", "no-store"]);
  assert.equal(w.entries.get(absolute(path)).text, current);
});

test("on-demand modules are verified, kept for later visits and read back from the cache", async () => {
  const speed = "export const speed = 1;";
  const path = absolute("./assets/speed." + hash(speed) + ".js");
  const w = worker((url) => url.split("?")[0] === path ? basic(speed) : basic("unexpected", 404));
  assert.equal(await (await w.request(path).response).text(), speed);
  assert.deepEqual(w.modes, [[path, "default"]]);
  assert.equal(w.entries.get(path).text, speed);
  assert.equal(await (await w.request(path).response).text(), speed);
  assert.equal(w.calls.length, 1);
  // A retry URL is served too but never stored under its query key.
  assert.equal(await (await w.request(path + "?retry=1").response).text(), speed);
  assert.ok(!w.entries.has(path + "?retry=1"));
});

test("a slow background refresh does not undo a forced refresh that finished meanwhile", async () => {
  const [a, b, c] = ["A", "B", "C"].map(script);
  const asked = Promise.withResolvers();
  const release = Promise.withResolvers();
  let current = a;
  const w = worker(async (url) => {
    if (url === home) return basic(html(current));
    if (url === absolute(b)) {
      asked.resolve();
      await release.promise;
      return basic("B");
    }
    return basic(url === absolute(a) ? "A" : "C");
  });
  await w.activate();
  current = b;
  const visit = w.request(home, "navigate");
  await asked.promise;
  // What refresh.js does after downloading release C.
  w.entries.set(absolute(c), { text: "C", status: 200 });
  w.entries.set(home, { text: html(c), status: 200 });
  release.resolve();
  await visit.lifetime;
  assert.equal(w.entries.get(home).text, html(c));
  assert.ok(w.entries.has(absolute(c)));
});
