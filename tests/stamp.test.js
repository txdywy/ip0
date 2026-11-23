import assert from "node:assert/strict";
import test from "node:test";
import { stamp } from "../scripts/stamp.js";

test("asset URLs carry current content hashes (run node scripts/stamp.js)", () => {
  assert.deepEqual(stamp(), []);
});
