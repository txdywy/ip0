import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { filesOf, refreshSite, releaseOf } from "../public/refresh.js";

const home = "https://ip0.test/";
const name = (stem, text, ext = "js") => `./assets/${stem}.${createHash("sha256").update(text).digest("hex").slice(0, 10)}.${ext}`;
const absolute = (path) => new URL(path, home).href;
const pageOf = (app, style = "body{}") => `<!doctype html><link href="${name("style", style, "css")}"><script src="${name("app", app)}"></script><body><main></main></body></html>`;

// A site whose cache holds release "old" while the server may already have another one.
function site(serve, { registered = true, broken = false } = {}) {
  const entries = new Map([[home, pageOf("old")], [absolute(name("app", "old")), "old"], [absolute("/fonts/flags.woff2"), "old font"]]);
  const log = [];
  let updates = 0;
  const cache = {
    keys: async () => [...entries.keys()].map((url) => ({ url })),
    put: async (url, response) => {
      if (broken) throw new Error("quota");
      log.push(url);
      entries.set(url, await response.text());
    },
    delete: async (url) => entries.delete(url),
  };
  const modes = new Set();
  return {
    entries, log, modes, updates: () => updates,
    run: (limitMs) => refreshSite({
      home, crypto: webcrypto, limitMs,
      caches: { open: async () => cache },
      serviceWorker: { getRegistration: async () => registered ? { update: async () => { updates += 1; } } : undefined },
      fetch: async (url, { cache: mode, signal }) => {
        modes.add(mode);
        const body = serve(url);
        if (body === "hang") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("timeout"))));
        return body === undefined ? new Response("", { status: 503 }) : new Response(body);
      },
    }),
  };
}
const release = (app) => (url) => ({
  [home]: pageOf(app), [absolute(name("app", app))]: app, [absolute(name("style", "body{}", "css"))]: "body{}", [absolute("/fonts/flags.woff2")]: "new font",
})[url];

test("one refresh replaces the kept page with the current release, storing the page last", async () => {
  const s = site(release("new"));
  assert.equal(await s.run(), releaseOf([absolute(name("app", "new")), absolute(name("style", "body{}", "css"))]));
  assert.equal(s.entries.get(home), pageOf("new"));
  assert.equal(s.entries.get(absolute(name("app", "new"))), "new");
  assert.equal(s.entries.get(absolute("/fonts/flags.woff2")), "new font");
  assert.equal(s.log.at(-1), home);
  assert.deepEqual([...s.modes], ["reload"]);
  assert.equal(s.updates(), 1);
});

test("nothing is touched unless the whole new release arrived intact", async () => {
  const good = release("new");
  const app = absolute(name("app", "new"));
  const failures = {
    offline: () => undefined,
    "one file missing": (url) => url === app ? undefined : good(url),
    "wrong bytes": (url) => url === app ? "tampered" : good(url),
    "cut-off page": (url) => url === home ? pageOf("new").split("</body>")[0] : good(url),
    "a login page": (url) => url === home ? "<html><body>sign in</body></html>" : good(url),
    "never answers": (url) => url === app ? "hang" : good(url),
  };
  for (const [label, serve] of Object.entries(failures)) {
    const s = site(serve);
    const before = [...s.entries];
    await assert.rejects(s.run(50), undefined, label);
    assert.deepEqual([...s.entries], before, label);
  }
});

test("without a worker nothing is stored, and full storage drops only the old page", async () => {
  const plain = site(release("new"), { registered: false });
  const before = [...plain.entries];
  await plain.run();
  assert.deepEqual([...plain.entries], before);
  const full = site(release("new"), { broken: true });
  await full.run();
  assert.ok(!full.entries.has(home), "the reload must ask the network");
  assert.ok(full.entries.has(absolute(name("app", "old"))));
});

test("the real page is recognised as complete, and the cache name matches the worker's", () => {
  const read = (path) => readFileSync(new URL("../public/" + path, import.meta.url), "utf8");
  const files = filesOf(read("index.html"), home);
  assert.ok(files.size >= 7);
  assert.equal(releaseOf(files.keys()).split(" ").length, 2);
  assert.equal(read("refresh.js").match(/cacheName = "([^"]+)"/)[1], read("sw.js").match(/CACHE = "([^"]+)"/)[1]);
});
