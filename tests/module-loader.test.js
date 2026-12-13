import assert from "node:assert/strict";
import test from "node:test";
import { retryableModule } from "../public/lib.js";

test("a stalled import times out; concurrent calls share one attempt and a late import cannot win", async () => {
  const seen = [];
  let finishStalled;
  const load = retryableModule((suffix) => {
    seen.push(suffix);
    if (!suffix) return new Promise((resolve) => { finishStalled = resolve; });
    return "fresh";
  }, 10);
  const pending = load();
  assert.equal(load(), pending);
  await assert.rejects(pending, { name: "TimeoutError" });
  assert.equal(await load(), "fresh");
  finishStalled("late");
  assert.equal(await load(), "fresh");
  assert.deepEqual(seen, ["", "?retry=1"]);
});

test("failed imports get a distinct URL on each retry", async () => {
  const seen = [];
  const load = retryableModule((suffix) => {
    seen.push(suffix);
    if (seen.length < 3) throw new Error("offline");
    return "ready";
  });
  await assert.rejects(load(), /offline/);
  await assert.rejects(load(), /offline/);
  assert.equal(await load(), "ready");
  assert.deepEqual(seen, ["", "?retry=1", "?retry=2"]);
});

test("on a slow link a retry still accepts the import that timed out once it arrives", async () => {
  const seen = [];
  let finishSlow;
  const load = retryableModule((suffix) => {
    seen.push(suffix);
    if (!suffix) return new Promise((resolve) => { finishSlow = resolve; });
    return new Promise(() => {});
  }, 20);
  await assert.rejects(load(), { name: "TimeoutError" });
  const retry = load();
  finishSlow("slow but complete");
  assert.equal(await retry, "slow but complete");
  assert.equal(await load(), "slow but complete");
  assert.deepEqual(seen, ["", "?retry=1"]);
});

test("an import that finishes while nobody waits is reused instead of loading again", async () => {
  const seen = [];
  let finishSlow;
  const load = retryableModule((suffix) => {
    seen.push(suffix);
    return new Promise((resolve) => { finishSlow = resolve; });
  }, 10);
  await assert.rejects(load(), { name: "TimeoutError" });
  finishSlow("arrived later");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(await load(), "arrived later");
  assert.deepEqual(seen, [""]);
});

test("an earlier import that fails does not fail the retry in progress", async () => {
  const seen = [];
  let failSlow;
  const load = retryableModule((suffix) => {
    seen.push(suffix);
    if (!suffix) return new Promise((_, reject) => { failSlow = reject; });
    return new Promise((resolve) => setTimeout(() => resolve("fresh"), 5));
  }, 10);
  await assert.rejects(load(), { name: "TimeoutError" });
  const retry = load();
  failSlow(new Error("dropped"));
  assert.equal(await retry, "fresh");
});

test("a failed new import waits for an earlier success within the retry window", async () => {
  const slow = Promise.withResolvers();
  const load = retryableModule(suffix => suffix ? Promise.reject(Error("offline")) : slow.promise, 40);
  await assert.rejects(load(), { name: "TimeoutError" });
  const retry = load();
  setTimeout(() => slow.resolve("ready"), 3);
  assert.equal(await retry, "ready");
  assert.equal(await load(), "ready");
});
