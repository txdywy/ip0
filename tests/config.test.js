import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { geoProviders, probes } from "../public/endpoints.js";

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
const headers = read("_headers");
const policyFor = (path) => headers.match(new RegExp(`^${path.replace(/[.]/g, "\\.")}\n  Content-Security-Policy: (.+)$`, "m"))[1];
const csp = policyFor("/");
const probePage = read("probe/index.html");
const probeAllowed = new RegExp(probePage.match(/const allowed = \/(.+)\/;/)[1]);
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
      assert.ok(script.includes(`${url.origin}${url.pathname}`), `script-src misses ${url.href}`);
    } else {
      assert.ok(connect.includes(url.origin), `connect-src misses ${url.origin}`);
    }
  }
  for (const provider of geoProviders) {
    const { origin } = new URL(provider.url("192.0.2.1"));
    assert.ok(connect.includes(origin), `connect-src misses ${origin}`);
  }
});

test("CSP does not keep hosts that are no longer used", () => {
  const used = new Set([
    ...providers.filter((provider) => !["frame", "stun"].includes(provider.request)).map((provider) => new URL(provider.url).origin),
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

test("JSONP callback hash matches the sandbox script", () => {
  const app = read("app.js");
  const callback = app.match(/const callback = '(.+)';/)[1];
  const hash = `sha256-${createHash("sha256").update(callback).digest("base64")}`;
  assert.ok(app.includes(`const callbackHash = "${hash}"`), "app.js callbackHash is stale");
  assert.ok(directive("script-src").includes(`'${hash}'`), "_headers script-src hash is stale");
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
