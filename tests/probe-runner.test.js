import assert from "node:assert/strict";
import test from "node:test";
import { createProbeRunner } from "../public/probe-runner.js";

const shared = { url: "https://shared.test/", stack: "dual" };
const v4 = { url: "https://v4.test/", stack: "IPv4" };
const v6 = { url: "https://v6.test/", stack: "IPv6" };
const row = (family, ...providers) => ({ family, providers });
const report = () => {};
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("a shared request is cancelled when its last row chooses a fallback", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const ipv4 = Promise.withResolvers();
  const ipv6 = Promise.withResolvers();
  const run = createProbeRunner((provider, signal) => {
    if (provider === v4) return ipv4.promise;
    if (provider === v6) return ipv6.promise;
    requests.push(signal);
    if (requests.length === 2) return Promise.resolve({ family: "IPv6" });
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }, 2500);

  const a = run(row("IPv4", shared, v4), report);
  const b = run(row("IPv6", shared, v6), report);
  assert.equal(requests.length, 1);
  mock.timers.tick(2500);
  ipv4.resolve({ family: "IPv4" });
  assert.equal((await a).provider, v4);
  assert.equal(requests[0].aborted, false);
  ipv6.resolve({ family: "IPv6" });
  assert.equal((await b).provider, v6);
  await nextTurn();
  assert.equal(requests[0].aborted, true);
  assert.equal((await run(row("IPv6", shared), report)).provider, shared);
  assert.equal(requests.length, 2);
});

test("a completed dual-stack result is reused within its own detection", async () => {
  let calls = 0;
  const fetch = async () => ({ family: ++calls === 1 ? "IPv4" : "IPv6" });
  const firstRun = createProbeRunner(fetch, 2500);
  assert.equal((await firstRun(row("IPv4", shared), report)).result.family, "IPv4");
  const mismatch = await firstRun(row("IPv6", shared), report);
  assert.equal(mismatch.failures.get(0).family, "IPv4");
  assert.equal(calls, 1);
  const secondRun = createProbeRunner(fetch, 2500);
  assert.equal((await secondRun(row("IPv6", shared), report)).result.family, "IPv6");
  assert.equal(calls, 2);
});

test("a last resort waits for every earlier request to fail", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const primary = Promise.withResolvers();
  const fallback = { ...v4, url: "https://fallback.test/" };
  const last = { ...v4, url: "https://last.test/", lastResort: true };
  const launched = [];
  const run = createProbeRunner(async (provider) => {
    if (provider === v4) return primary.promise;
    if (provider === fallback) throw new Error("unavailable");
    return { family: "IPv4" };
  }, 2500);

  const result = run(row("IPv4", v4, fallback, last), (_, provider) => launched.push(provider));
  mock.timers.tick(2500);
  await nextTurn();
  assert.deepEqual(launched, [v4, fallback]);
  primary.reject(new Error("timed out"));
  assert.equal((await result).provider, last);
});

test("hedges from the original prefetch time and cancels a losing request", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const seen = [];
  let primarySignal;
  const fallback = { ...v4, url: "https://fallback.test/" };
  const run = createProbeRunner((provider, signal) => {
    if (provider === fallback) return Promise.resolve({ family: "IPv4" });
    primarySignal = signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }, 2500, (provider) => provider === v4 ? 2000 : 0);
  const result = run(row("IPv4", v4, fallback), (_, provider) => seen.push(provider));
  mock.timers.tick(499);
  assert.deepEqual(seen, [v4]);
  mock.timers.tick(1);
  assert.equal((await result).provider, fallback);
  assert.equal(primarySignal.aborted, true);
});
