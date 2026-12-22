import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import test from "node:test";
import { dnsExit, geoProviders, probes } from "../public/endpoints.js";

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
const headers = read("_headers");
const policyFor = (path) => headers.match(new RegExp(`^${path.replace(/[.]/g, "\\.")}\n  Content-Security-Policy: (.+)$`, "m"))[1];
const csp = policyFor("/");
const probePage = read("probe/index.html");
const probeAllowed = new RegExp(probePage.match(/const allowed = \/(.+)\/;/)[1]);
const probeScripts = new RegExp(probePage.match(/const scripts = \/(.+)\/;/)[1]);
const directive = (name) => csp.match(new RegExp(`(?:^|; )${name} ([^;]+)`))[1].split(" ");
const providers = Object.values(probes).flatMap((families) => Object.values(families).flat());

test("CSP allows every probe and lookup host", () => {
  const connect = directive("connect-src");
  const script = directive("script-src");
  for (const provider of providers) {
    const url = new URL(provider.url);
    if (provider.request === "stun") {
      // WebRTC is outside CSP connect-src; only the STUN URL shape matters.
      assert.match(provider.url, /^stun:[a-z0-9.-]+:\d+$/, `bad STUN URL ${provider.url}`);
    } else if (provider.request === "frame") {
      assert.ok(probeAllowed.test(provider.url), `probe/index.html does not allow ${provider.url}`);
    } else if (provider.request === "jsonp") {
      // JSONP runs only inside the sandboxed probe page; the main page must not trust it.
      assert.ok(probeScripts.test(provider.url), `probe/index.html does not load ${provider.url}`);
      const probeScript = policyFor("/probe/").match(/script-src ([^;]+)/)[1].split(" ");
      assert.ok(probeScript.includes(`${url.origin}${url.pathname}`), `/probe/ script-src misses ${url.href}`);
      assert.ok(!script.some((source) => source.includes(url.hostname)), `main script-src still trusts ${url.hostname}`);
    } else {
      assert.ok(connect.includes(url.origin), `connect-src misses ${url.origin}`);
    }
  }
  for (const provider of geoProviders) {
    const { origin } = new URL(provider.url("192.0.2.1"));
    assert.ok(connect.includes(origin), `connect-src misses ${origin}`);
  }
  for (const source of dnsExit.sources) assert.ok(connect.includes(source), `connect-src misses ${source}`);
});

test("the DNS exit check reads one ID and asks for distinct names inside the allowed hosts", () => {
  assert.equal(dnsExit.id.read("c079b8b0670a4f31\n"), "c079b8b0670a4f31");
  for (const bad of ["", "<html>", "a.b.c.d.e.f", "x".repeat(50)]) assert.equal(dnsExit.id.read(bad), undefined);
  const names = dnsExit.names("c079b8b0670a4f31");
  assert.equal(new Set(names).size, 6);
  for (const url of names) assert.ok(new URL(url).hostname.endsWith(".c079b8b0670a4f31" + dnsExit.sources[1].slice("https://*".length)));
  for (const { url } of [dnsExit.id, dnsExit.result("c079b8b0670a4f31")]) assert.equal(new URL(url).origin, dnsExit.sources[0]);
});

test("CSP does not keep hosts that are no longer used", () => {
  const used = new Set([
    ...dnsExit.sources,
    ...providers.filter((provider) => !["frame", "stun"].includes(provider.request)).map((provider) => new URL(provider.url).origin),
    "https://speed.cloudflare.com/__down",
    "https://speed.cloudflare.com/__up",
    ...geoProviders.map((provider) => new URL(provider.url("192.0.2.1")).origin),
  ]);
  const analytics = /google-analytics\.com|googletagmanager\.com|\*\.google\.com|cloudflareinsights\.com/;
  for (const source of directive("connect-src")) {
    // 'self' carries Cloudflare Web Analytics reports to /cdn-cgi/rum on this site.
    if (source === "'self'" || analytics.test(source)) continue;
    assert.ok(used.has(source), `connect-src keeps unused ${source}`);
  }
});

test("HTML pages carry the expected policies", () => {
  assert.equal(policyFor("/index.html"), csp, "/ and /index.html policies differ");
  assert.equal(policyFor("/probe/index.html"), policyFor("/probe/"), "/probe/ and /probe/index.html policies differ");
  assert.ok(directive("frame-src").includes("'self'"), "main page cannot embed the probe frame");
  const script = probePage.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = `sha256-${createHash("sha256").update(script).digest("base64")}`;
  assert.ok(policyFor("/probe/").includes(`script-src '${hash}'`), "probe/index.html script hash is stale");
});

test("the main page runs no third-party script besides analytics", () => {
  for (const source of directive("script-src")) {
    assert.ok(/^'(?:self|sha256-[A-Za-z0-9+/=]+)'$|^https:\/\/(?:www\.googletagmanager\.com|static\.cloudflareinsights\.com)$/.test(source), `unexpected script-src ${source}`);
  }
  assert.equal(directive("script-src").filter((source) => source.startsWith("'sha256-")).length, 1, "only the inline loading script should be hashed");
});

test("last-resort endpoints come after every hedged endpoint", () => {
  for (const families of Object.values(probes)) {
    for (const list of Object.values(families)) {
      const first = list.findIndex((provider) => provider.lastResort);
      if (first >= 0) assert.ok(list.slice(first).every((provider) => provider.lastResort), "lastResort must be at the end");
    }
  }
});

test("every row lists endpoints that can answer in its family", () => {
  for (const [group, families] of Object.entries(probes)) {
    for (const [family, list] of Object.entries(families)) {
      assert.ok(list.length > 0, `${group} ${family} is empty`);
      for (const provider of list) {
        assert.ok([family, "dual"].includes(provider.stack), `${provider.url} cannot answer ${family}`);
      }
    }
  }
});

test("the inline loading screen is allowed by CSP and fits the first round trip", () => {
  const page = read("index.html");
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const styles = [...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, "index.html should have exactly one inline script");
  assert.equal(styles.length, 1, "index.html should have exactly one inline style");
  const hash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
  assert.ok(directive("script-src").includes(hash(scripts[0])), "_headers script-src misses the inline loading script hash");
  assert.ok(directive("style-src").includes(hash(styles[0])), "_headers style-src misses the inline loading style hash");
  assert.ok(!/<link rel="stylesheet"/.test(page.replace(/<noscript>[\s\S]*?<\/noscript>/g, "")), "a render-blocking stylesheet would delay the loading screen");
  // Cloudflare compresses HTML, so the gzip size is what the first round trip carries.
  assert.ok(gzipSync(page).length < 14 * 1024, "compressed index.html should fit in about one TCP round trip (14 KB)");
});

test("only the location lookup is preconnected, never a host whose latency is measured", () => {
  const page = read("index.html");
  const preconnected = [...page.matchAll(/<link rel="preconnect" href="([^"]+)" crossorigin>/g)].map((match) => match[1]);
  assert.deepEqual(preconnected, [new URL(geoProviders[0].url("192.0.2.1")).origin]);
  const measured = new Set(providers.filter((provider) => /^https:/.test(provider.url)).map((provider) => new URL(provider.url).origin));
  for (const origin of preconnected) assert.ok(!measured.has(origin), `${origin} is a probe; a warm connection would skew its latency`);
});

test("app.js tells the loading screen when the page is ready", () => {
  assert.match(read("app.js"), /dispatchEvent\(new Event\("ip0:ready"\)\)/);
});

test("versioned files are cached for good and the offline copy stays fresh", () => {
  const html = read("index.html");
  const block = (path) => headers.match(new RegExp(`^${path.replace(/[.*]/g, "\\$&")}\n((?:  .+\n?)+)`, "m"))[1];
  for (const name of ["style.css", "lib.js", "endpoints.js", "probe-runner.js", "report.js", "analytics.js", "app.js"]) {
    const [stem, extension] = name.split(".");
    const match = html.match(new RegExp("assets/(" + stem + "\\.[0-9a-f]{10}\\." + extension + ")"));
    assert.ok(match, name + " must stay versioned");
    const digest = createHash("sha256").update(read("assets/" + match[1])).digest("hex").slice(0, 10);
    assert.equal(match[1], stem + "." + digest + "." + extension);
  }
  assert.match(block("/assets/*"), /Cache-Control: public, max-age=31536000, immutable/);
  const workerCache = block("/sw.js").match(/^  Cache-Control: (.+)$/m)[1].split(/,\s*/);
  for (const directive of ["no-cache", "no-store", "private", "max-age=0", "must-revalidate"]) {
    assert.ok(workerCache.includes(directive), `sw.js needs ${directive} on the custom domain`);
  }
  assert.ok(!workerCache.includes("immutable"));
  assert.match(block("/*"), /Strict-Transport-Security: max-age=\d+/);
});

test("the offline copy is registered only after the checks and never touches other sites", () => {
  const app = read("app.js");
  assert.match(app, /addEventListener\("ip0:measurements-done", \(\) => \{\n\s+navigator\.serviceWorker\.register\("\/sw\.js"\)/);
  const worker = read("sw.js");
  assert.match(worker, /if \(url\.origin !== self\.location\.origin\) return;/);
  assert.doesNotMatch(worker, /clients\.claim/);
});

test("early requests in index.html match each row's first fetchable endpoint", () => {
  const page = read("index.html");
  const block = page.match(/window\.ip0Early = new Map\(window\.ip0Legacy \? \[\] : \[([\s\S]*?)\]\.map/)[1];
  const inline = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort();
  const expected = new Set();
  for (const families of Object.values(probes)) {
    for (const [first] of Object.values(families)) {
      if (["json", "text", undefined].includes(first.request)) expected.add(first.url);
    }
  }
  assert.deepEqual(inline, [...expected].sort());
});

test("the canonical, sitemap and discovery documents agree on the public homepage", () => {
  const page = read("index.html");
  const url = "https://ip0.hackx64.eu.org/";
  assert.ok(page.includes(`<link rel="canonical" href="${url}">`));
  assert.ok(page.includes(`<meta property="og:url" content="${url}">`));
  assert.ok(page.includes(`<meta property="og:image" content="${url}og.png">`));
  for (const [file, width] of [["og.png", 1200], ["apple-touch-icon.png", 180]]) {
    assert.equal(readFileSync(new URL(`../public/${file}`, import.meta.url)).readUInt32BE(16), width, file);
  }
  assert.equal(page.match(/rel="canonical"/g)?.length, 1);
  assert.ok(read("sitemap.xml").includes(`<loc>${url}</loc>`));
  assert.ok(read("robots.txt").includes(`Sitemap: ${url}sitemap.xml`));
  assert.ok(read("llms.txt").includes(`(${url})`));
  for (const path of ["/probe/", "/probe/index.html"]) {
    const section = headers.split("\n\n").find((block) => block.startsWith(path + "\n"));
    assert.match(section, /X-Robots-Tag: noindex/);
    assert.match(section, /Cache-Control: [^\n]*no-transform/);
  }
});

test("the inline script avoids syntax that old browsers cannot parse", () => {
  // Old browsers must still run it to show the upgrade hint, so no ?., ??, ??= or catch without a binding.
  const script = read("index.html").match(/<script>([\s\S]*?)<\/script>/)[1];
  const code = script.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code, /\?\.|\?\?|catch\s*\{/);
  assert.match(script, /window\.ip0Legacy = /);
});

test("the speed integration grants only provider-scoped network permissions", () => {
  assert.deepEqual(directive("frame-src"), ["'self'"]);
  assert.deepEqual(directive("worker-src"), ["'self'"]);
  assert.ok(!csp.includes("https://speed.cloudflare.com/__results"));
  assert.ok(!csp.includes("measurement-lab.org") && !csp.includes("locate.measurementlab.net"));
  for (const version of ["v4", "v5", "v6", "v7"]) {
    assert.match(policyFor(`/vendor/ndt7-0.1.5/ip0-worker-${version}.js`), /connect-src https:\/\/locate\.measurementlab\.net\/v2\/nearest\/ndt\/ndt7;/);
  }
  for (const kind of ["download", "upload"]) {
    assert.match(policyFor(`/vendor/ndt7-0.1.5/ndt7-${kind}-worker.js`), /connect-src wss:\/\/\*\.measurement-lab\.org$/);
  }
  assert.doesNotMatch(policyFor("/probe/"), /speedtest|measurementlab/);
});

test("unknown paths get a static 404 page and nothing can frame the site from elsewhere", () => {
  // Without 404.html, Pages serves index.html for every path, with no CSP or frame protection.
  const page = read("404.html");
  assert.match(page, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(page, /<script/i);
  assert.match(page, /href="\/"/);
  assert.match(headers.match(/^\/\*\n((?:  .+\n?)+)/m)[1], /X-Frame-Options: SAMEORIGIN/);
});

test("the outdated-browser check covers every feature the page relies on", () => {
  const script = read("index.html").match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const feature of ["noModule", "BigInt", "replaceChildren", "Promise.any", 'CSS.supports("inset", "0")']) {
    assert.ok(script.includes(feature), `missing ${feature}`);
  }
  // The translate property needs Chrome 104; the page targets Chrome 87.
  assert.doesNotMatch(read("style.css"), /^\s*translate:/m);
});
