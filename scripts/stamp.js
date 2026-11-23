// Adds content hashes to the page's asset URLs (e.g. ./app.js?v=1a2b3c4d5e), so a
// deploy reaches browsers at once even when a CDN setting stretches cache lifetimes.
// Run `node scripts/stamp.js` after editing anything in public/; the test suite
// fails while a reference is stale.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../public/", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);

// Point every ./name reference in `text` at ?v=<hash of that file>.
function retarget(text, names, hashes) {
  let out = text;
  for (const name of names) {
    const pattern = new RegExp(`(["']\\./${name.replace(/[.]/g, "\\.")})(?:\\?v=[0-9a-f]+)?(["'])`, "g");
    out = out.replace(pattern, `$1?v=${hashes[name]}$2`);
  }
  return out;
}

// Files are processed so each one's hash covers the references inside it.
export function stamp({ write = false } = {}) {
  const hashes = {};
  const output = {};
  const plan = [
    ["lib.js", []],
    ["endpoints.js", ["lib.js"]],
    ["probe-runner.js", []],
    ["app.js", ["lib.js", "endpoints.js", "probe-runner.js"]],
    ["style.css", []],
    ["analytics.js", []],
    ["index.html", ["style.css", "lib.js", "endpoints.js", "probe-runner.js", "analytics.js", "app.js"]],
  ];
  for (const [name, deps] of plan) {
    output[name] = retarget(read(name), deps, hashes);
    hashes[name] = hash(output[name]);
  }
  const changed = plan.map(([name]) => name).filter((name) => output[name] !== read(name));
  if (write) for (const name of changed) writeFileSync(new URL(name, root), output[name]);
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const changed = stamp({ write: !process.argv.includes("--check") });
  console.log(changed.length ? `${process.argv.includes("--check") ? "stale" : "updated"}: ${changed.join(", ")}` : "up to date");
  if (changed.length && process.argv.includes("--check")) process.exit(1);
}
