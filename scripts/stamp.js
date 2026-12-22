// Produce immutable, content-addressed files in public/assets. The source
// modules in public/ remain readable by Node. Keep published fingerprints so
// a page already open during a deploy can still load its own version.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../public/", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8");
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 10);
const stampName = (name, content) => name.replace(/\.(js|css)$/, (_, ext) => "." + hash(content) + "." + ext);

export function stamp({ write = false } = {}) {
  const fingerprint = {};
  const output = {};
  // Preserve the upstream distribution and existing worker URLs. In the
  // v7 driver only, return a distinct nonzero code for both watchdogs.
  const ndt = "vendor/ndt7-0.1.5/";
  const driver = read(ndt + "ndt7.js");
  const watchdog = /setTimeout\(\(\) => worker\.resolve\(0\), (10000|12000)\)/g;
  if (driver.match(watchdog)?.length !== 2) throw new Error("Review NDT7 timeout handling after the SDK update");
  output[ndt + "ndt7-ip0-v7.js"] =
    "// Modified by ip0: a connection or measurement timeout returns 3. See scripts/stamp.js.\n" +
    driver.replace(watchdog, "setTimeout(() => worker.resolve(3), $1)");

  const plan = [
    ["lib.js", []],
    ["endpoints.js", ["lib.js"]],
    ["probe-runner.js", []],
    ["report.js", ["lib.js", "endpoints.js"]],
    ["speed.js", ["lib.js"]],
    ["refresh.js", []],
    ["app.js", ["lib.js", "endpoints.js", "probe-runner.js", "speed.js", "report.js", "refresh.js"]],
    ["style.css", []],
    ["analytics.js", []],
  ];
  for (const [name, imports] of plan) {
    let content = read(name);
    for (const dep of imports) content = content.replaceAll('"./' + dep + '"', '"./' + fingerprint[dep] + '"');
    if (name === "speed.js") content = content.replaceAll('"./vendor/', '"../vendor/');
    if (name === "style.css") content = content.replaceAll('url("./fonts/', 'url("../fonts/');
    fingerprint[name] = stampName(name, content);
    output["assets/" + fingerprint[name]] = content;
  }
  let html = read("index.html");
  for (const [name, asset] of Object.entries(fingerprint)) {
    const [base, ext] = name.split(".");
    const pattern = new RegExp('(\\b(?:href|src)=")\\./(?:assets/)?' + base + '(?:\\.[0-9a-f]{10})?\\.' + ext + '(?:\\?v=[0-9a-f]{10})?"', "g");
    html = html.replace(pattern, (_, open) => open + "./assets/" + asset + '"');
  }
  output["index.html"] = html;
  const changed = Object.keys(output).filter((name) => {
    try { return output[name] !== read(name); }
    catch (error) { if (error.code === "ENOENT") return true; throw error; }
  });
  if (write && changed.length) {
    mkdirSync(new URL("assets/", root), { recursive: true });
    for (const name of changed) writeFileSync(new URL(name, root), output[name]);
  }
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const changed = stamp({ write: !check });
  console.log(changed.length ? (check ? "stale: " : "updated: ") + changed.join(", ") : "up to date");
  if (changed.length && check) process.exit(1);
}
