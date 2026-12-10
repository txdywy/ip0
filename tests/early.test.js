import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
// Only the early-request part; the browser check before it sets window.ip0Legacy.
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1].split("// 首屏加载画面")[0].split("// @legacy-end")[1];

function start(fetch, { startTime = 1000, entries } = {}) {
  let now = startTime;
  const timers = new Set();
  const window = { ip0Legacy: false };
  const performance = { now: () => now };
  if (entries) performance.getEntriesByName = (url, type) => (type === "resource" ? entries(url) : []);
  vm.runInNewContext(script, {
    AbortController, fetch, performance, window,
    setTimeout: (callback, delay) => {
      assert.equal(delay, 10000);
      timers.add(callback);
      return callback;
    },
    clearTimeout: (timer) => timers.delete(timer),
  });
  return { window, timers, advanceTo: (ms) => { now = ms; } };
}

test("early fetches abort 10 seconds after launch even before loading the app", async () => {
  const signals = [];
  const { window, timers, advanceTo } = start((_, { signal }) => {
    signals.push(signal);
    return new Promise((__, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  assert.equal(signals.length, 6);
  assert.ok(signals.every((signal) => !signal.aborted));
  advanceTo(11000);
  for (const callback of timers) callback();
  assert.ok(signals.every((signal) => signal.aborted));
  for (const { promise } of window.ip0Early.values()) assert.equal((await promise).error, "timeout");
  assert.equal(timers.size, 0);
});

test("rejects old responses even if the browser throttled the timeout callback", async () => {
  const waiting = Promise.withResolvers();
  const { window, timers, advanceTo } = start(() => waiting.promise);
  advanceTo(13000);
  waiting.resolve({ ok: true, status: 200, text: async () => "192.0.2.1" });
  for (const { promise } of window.ip0Early.values()) assert.equal((await promise).error, "timeout");
  assert.equal(timers.size, 0);
});

test("a cancelled prefetch aborts its actual fetch without affecting other endpoints", async () => {
  const signals = [];
  const { window } = start((_, { signal }) => {
    signals.push(signal);
    return new Promise((__, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const [entry] = window.ip0Early.values();
  entry.abort();
  assert.equal((await entry.promise).error, "cancelled");
  assert.equal(signals.filter((signal) => signal.aborted).length, 1);
});

test("latency comes from Resource Timing, not from when the busy page got round to the callback", async () => {
  const { window, advanceTo } = start(async () => ({ ok: true, status: 200, text: async () => "192.0.2.1" }), {
    // An entry from an earlier visit to the same URL must not be used.
    entries: (url) => (url.includes("amazonaws") ? [] : [{ startTime: 400, responseEnd: 450 }, { startTime: 1000.2, responseEnd: 1180.6 }]),
  });
  advanceTo(1300);
  for (const [url, { promise }] of window.ip0Early) {
    assert.equal((await promise).ms, url.includes("amazonaws") ? 300 : 180, url);
  }
});
