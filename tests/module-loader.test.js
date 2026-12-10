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
