import assert from "node:assert/strict";
import test from "node:test";
import { createProbeRunner, createStunPool, findResolvers } from "../public/probe-runner.js";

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

test("one server shares ICE, answers either family first and cancels only the last subscription", async () => {
  for (const [first, other] of [["IPv6", "IPv4"], ["IPv4", "IPv6"]]) {
    let starts = 0, send, signal;
    const query = createStunPool((url, abort, accept) => {
      starts++;
      signal = abort;
      send = accept;
      return new Promise(resolve => abort.addEventListener("abort", resolve));
    });
    const a = new AbortController(), b = new AbortController();
    const answered = query({url: "stun:one", stack: first}, a.signal);
    const pending = query({url: "stun:one", stack: other}, b.signal);
    assert.equal(starts, 1);
    send(first, "first");
    assert.deepEqual((await answered).data, ["first"]);
    a.abort();
    assert.equal(signal.aborted, false);
    send(other, "other");
    assert.deepEqual((await pending).data, ["first", "other"]);
    assert.ok(signal.aborted);
  }
});

test("cancelling an ICE hedge does not cancel its sibling", async () => {
  let send, signal;
  const pool = createStunPool((url, abort, accept) => {
    send = accept;
    signal = abort;
    return new Promise(resolve => abort.addEventListener("abort", resolve));
  });
  const a = new AbortController(), b = new AbortController();
  const v4 = pool({url: "stun:one", stack: "IPv4"}, a.signal);
  const v6 = pool({url: "stun:one", stack: "IPv6"}, b.signal);
  a.abort();
  await assert.rejects(v4, { name: "AbortError" });
  assert.equal(signal.aborted, false);
  send("IPv6", "2606:4700::1");
  assert.deepEqual((await v6).data, ["2606:4700::1"]);
  assert.ok(signal.aborted);
});

test("a STUN row that joins after the others left starts a new gather", async () => {
  const signals = [];
  const pool = createStunPool((url, abort, accept) => {
    signals.push(abort);
    if (signals.length === 2) accept("IPv6", "2001:db8::1");
    return new Promise(resolve => abort.addEventListener("abort", resolve));
  });
  const first = new AbortController();
  const leaving = pool({ url: "stun:one", stack: "IPv4" }, first.signal);
  first.abort();
  await assert.rejects(leaving);
  assert.ok(signals[0].aborted);
  const late = await pool({ url: "stun:one", stack: "IPv6" }, new AbortController().signal);
  assert.equal(signals.length, 2);
  assert.deepEqual(late.data, ["2001:db8::1"]);
});

// Every request hangs until it is aborted, or for its own 10 s limit, like a blocked endpoint.
const blocked = (_, signal) => new Promise((_, reject) => {
  const timer = setTimeout(() => reject(new Error("请求超时")), 10000);
  signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

test("a row whose endpoints are all blocked gives up after 10 seconds, not 15", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const third = { ...v4, url: "https://third.test/" }, second = { ...v4, url: "https://second.test/" };
  let outcome;
  createProbeRunner(blocked, 2500)(row("IPv4", v4, second, third), report).then((value) => { outcome = value; });
  mock.timers.tick(2500);
  mock.timers.tick(2500);
  mock.timers.tick(4999);
  await nextTurn();
  assert.equal(outcome, undefined);
  mock.timers.tick(1);
  await nextTurn();
  assert.equal(outcome.result, undefined);
  assert.deepEqual([...outcome.failures.values()].map(({ message }) => message), ["请求超时", "请求超时", "请求超时"]);
});

test("a last resort still gets its own time after the hedged endpoints ran out", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const second = { ...v4, url: "https://second.test/" }, last = { ...v4, url: "https://last.test/", lastResort: true };
  const answer = Promise.withResolvers();
  const seen = [];
  const run = createProbeRunner((provider, signal) => (provider === last ? answer.promise : blocked(provider, signal)), 2500);
  const result = run(row("IPv4", v4, second, last), (_, provider) => seen.push(provider));
  mock.timers.tick(2500);
  mock.timers.tick(7500);
  assert.deepEqual(seen, [v4, second, last]);
  mock.timers.tick(9000);
  answer.resolve({ family: "IPv4" });
  assert.equal((await result).provider, last);
});

test("an early request that is already old does not use up its fallbacks' time", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const second = { ...v4, url: "https://second.test/" };
  const answer = Promise.withResolvers();
  const run = createProbeRunner((provider, signal) => (provider === second ? answer.promise : blocked(provider, signal)),
    2500, (provider) => (provider === v4 ? 14000 : 0));
  const result = run(row("IPv4", v4, second), report);
  mock.timers.tick(0);
  mock.timers.tick(7000);
  answer.resolve({ family: "IPv4" });
  assert.equal((await result).provider, second);
});

test("the DNS exit check waits only so long for its names and asks again while the list is empty", async () => {
  const service = {
    id: { url: "id", read: (text) => text || undefined },
    names: (id) => [`1.${id}`, `2.${id}`],
    result: (id) => ({ url: `result ${id}` }),
    read: (list) => list,
  };
  const run = async (answers) => {
    const asked = [], touched = [], waits = [];
    const outcome = await findResolvers(service, {
      ask: async ({ url }) => { asked.push(url); return url === "id" ? answers.id : answers.lists.shift(); },
      touch: (url) => { touched.push(url); return new Promise(() => {}); }, // Never loads, as when a firewall drops it.
      wait: async (ms) => { waits.push(ms); },
    }).catch((error) => error.message);
    return { outcome, asked, touched, waits };
  };
  assert.deepEqual(await run({ id: "x", lists: [[], ["a"]] }),
    { outcome: ["a"], asked: ["id", "result x", "result x"], touched: ["1.x", "2.x"], waits: [4000, 1000] });
  assert.equal((await run({ id: "x", lists: [[], [], []] })).outcome, "没有回显 DNS 服务器");
  assert.deepEqual((await run({ id: "", lists: [] })).touched, []);
});
