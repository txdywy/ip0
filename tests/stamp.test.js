import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { stamp } from "../scripts/stamp.js";

test("asset URLs carry current content hashes (run node scripts/stamp.js)", () => {
  assert.deepEqual(stamp(), []);
});

test("the generated module graph uses valid content hashes including deferred modules", () => {
  const read = path => readFileSync(new URL("../public/" + path, import.meta.url), "utf8");
  const seen = new Set();
  function visit(path) {
    if (seen.has(path)) return;
    seen.add(path);
    const source = read(path);
    const digest = createHash("sha256").update(source).digest("hex").slice(0, 10);
    assert.ok(path.endsWith("." + digest + ".js"), path);
    for (const [, child] of source.matchAll(/(?:from\s+|import\()["']\.\/([^"']+\.js)["']/g)) visit("assets/" + child);
  }
  const [, script] = read("index.html").match(/type="module" src="\.\/(assets\/app\.[^"]+\.js)"/);
  visit(script);
  for (const stem of ["app", "endpoints", "lib", "speed", "probe-runner", "report", "refresh"]) {
    assert.ok([...seen].some(name => name.startsWith("assets/" + stem + ".")), stem);
  }
});
