import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("endpoint health rejects the wrong CORS origin and address family", () => {
  const setup = `
    globalThis.fetch = async (url, { headers }) => {
      const { hostname } = new URL(url);
      let body = "";
      let allowOrigin = "*";
      if (hostname === "1.1.1.1") {
        if (headers.Origin !== "null") throw new Error("sandbox request origin is wrong");
        body = "ip=192.0.2.1";
        allowOrigin = "https://ip0.hackx64.eu.org";
      } else if (hostname === "1.0.0.1") {
        if (headers.Origin !== "null") throw new Error("sandbox request origin is wrong");
        body = "ip=192.0.2.1";
        allowOrigin = "null";
      } else if (hostname === "api.ipify.org" || hostname === "api-ipv4.ip.sb") {
        if (headers.Origin !== "https://ip0.hackx64.eu.org") throw new Error("page request origin is wrong");
        body = JSON.stringify({ ip: hostname === "api.ipify.org" ? "2001:db8::1" : "192.0.2.1" });
      }
      return new Response(body, {
        status: body ? 200 : 503,
        headers: { "access-control-allow-origin": allowOrigin },
      });
    };
  `;
  const script = fileURLToPath(new URL("../scripts/check-endpoints.js", import.meta.url));
  const run = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(setup)}`, script], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /❌.*1\.1\.1\.1.*缺少跨域许可/);
  assert.match(run.stdout, /✅.*1\.0\.0\.1.*192\.0\.2\.1/);
  assert.match(run.stdout, /❌.*api\.ipify\.org.*预期 IPv4，实际回显 IPv6/);
  assert.match(run.stdout, /✅.*api-ipv4\.ip\.sb.*192\.0\.2\.1/);
});
