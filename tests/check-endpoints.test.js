import assert from "node:assert/strict";
import test from "node:test";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { dnsExit } from "../public/endpoints.js";
import { plan } from "../scripts/report-health.js";
import { checkStun, failureKey, formatReport, makeStunRequest, readStunReply, runHealthChecks, runnerHasIPv6 } from "../scripts/check-endpoints.js";

const checkHealth = (options) => runHealthChecks({ retryMs: 0, dns: null, ...options });
const ipReader = ({ ip }) => ({ ip });
const readText = (ip) => ({ ip });
const probe = (url, stack, request, read = ipReader) => ({ url, stack, request, read });

test("endpoint health rejects the wrong CORS origin and address family", async () => {
  const results = await checkHealth({
    ipv6: false,
    geo: [],
    probeGroups: {
      cloudflare: { IPv4: [probe("https://1.1.1.1", "IPv4", "frame", readText), probe("https://1.0.0.1", "IPv4", "frame", readText)] },
      overseas: { IPv4: [probe("https://api.ipify.org", "IPv4"), probe("https://api-ipv4.ip.sb", "IPv4")] },
    },
    request: async (url, { headers }) => {
      const { hostname } = new URL(url);
      if (hostname === "1.1.1.1" || hostname === "1.0.0.1") {
        assert.equal(headers.Origin, "null");
        const allowOrigin = hostname === "1.1.1.1" ? "https://ip0.hackx64.eu.org" : "null";
        return new Response("45.76.10.20", { headers: { "access-control-allow-origin": allowOrigin } });
      }
      assert.equal(headers.Origin, "https://ip0.hackx64.eu.org");
      return Response.json({ ip: hostname === "api.ipify.org" ? "2606:4700::1" : "45.76.10.20" }, { headers: { "access-control-allow-origin": "*" } });
    },
  });
  const { text, failed } = formatReport(results);
  assert.equal(failed, 2);
  assert.match(text, /❌.*1\.1\.1\.1.*缺少跨域许可/);
  assert.match(text, /✅.*1\.0\.0\.1.*45\.76\.10\.20/);
  assert.match(text, /❌.*api\.ipify\.org.*预期 IPv4，实际回显 IPv6/);
  assert.match(text, /✅.*api-ipv4\.ip\.sb.*45\.76\.10\.20/);
});

test("IPv6 capability excludes loopback and link-local; absent routes are visible, not passes", async () => {
  const interfaces = {
    l0: [{ family: "IPv6", internal: true, address: "::1" }],
    eth0: [{ family: "IPv6", internal: false, address: "fe80::1234" }],
  };
  assert.equal(runnerHasIPv6(interfaces), false);
  interfaces.eth0.push({ family: "IPv6", internal: false, address: "2606:4700::1" });
  assert.equal(runnerHasIPv6(interfaces), true);
  const options = {
    geo: [],
    probeGroups: { domestic: { IPv6: [probe("https://ipv6.example.test/ip", "IPv6", "jsonp")] } },
  };
  const results = await checkHealth({
    ...options,
    ipv6: false,
    request: async () => assert.fail("must not request IPv6 on an IPv4-only runner"),
  });
  assert.equal(results[0].state, "unverified");
  assert.deepEqual(formatReport(results).failed, 0);
  assert.match(formatReport(results).text, /未验证 1 项/);
  const noRoute = await checkHealth({
    ...options,
    ipv6: true,
    request: async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(), { code: "ENETUNREACH" }) }); },
  });
  assert.equal(noRoute[0].state, "unverified");
  const timeout = new DOMException("timed out", "TimeoutError");
  const anyIpv6 = await checkHealth({
    ...options,
    ipv6: true,
    probeGroups: { domestic: { IPv6: [
      probe("https://good.example.test", "IPv6"),
      probe("https://slow.example.test", "IPv6"),
    ] } },
    request: async (url) => {
      if (url.includes("slow")) throw timeout;
      return Response.json({ ip: "2606:4700::1" }, { headers: { "access-control-allow-origin": "*" } });
    },
  });
  assert.deepEqual(anyIpv6.map(({ state }) => state), ["ok", "fail"]);
  const noIpv6 = await runHealthChecks({ ...options, dns: null, ipv6: true, request: async () => { throw timeout; } });
  assert.equal(noIpv6[0].state, "unverified");
});

test("IPv6 checks and validates JSONP without executing its response", async () => {
  const results = await checkHealth({
    ipv6: true,
    geo: [],
    probeGroups: {
      domestic: { IPv6: [
        probe("https://good.example.test/ip?other=1", "IPv6", "jsonp"),
        probe("https://bad.example.test/ip", "IPv6", "jsonp"),
      ] },
    },
    request: async (url) => {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("callback"), "receiveProbe");
      if (parsed.hostname.startsWith("good")) {
        assert.equal(parsed.searchParams.get("other"), "1");
        return new Response('/**/ receiveProbe({"ip":"2606:4700::1"});');
      }
      return new Response("<html>outage</html>");
    },
  });
  assert.deepEqual(results.map(({ state }) => state), ["ok", "fail"]);
  assert.match(results[1].note, /预期回调/);
});

test("STUN assesses each address family independently and distinguishes unavailable infrastructure", async () => {
  const probeGroups = { webrtc: {} };
  for (const family of ["IPv4", "IPv6"]) {
    probeGroups.webrtc[family] = [
      probe("stun:first.example.test:3478", family, "stun"),
      probe("stun:second.example.test:3478", family, "stun"),
    ];
  }
  const hits = [];
  const results = await checkHealth({
    ipv6: true,
    geo: [],
    probeGroups,
    stun: async ({ url, stack }) => {
      hits.push([url, stack]);
      return url.includes("first") && stack === "IPv4"
        ? { state: "ok", note: "UDP Binding 回显 IPv4" }
        : { state: "unreachable", note: "UDP 探测超时" };
    },
  });
  assert.equal(hits.length, 4);
  assert.deepEqual(results.map(({ state }) => state), ["ok", "fail", "unverified", "unverified"]);
});

test("STUN matching replies must report a well-formed mapped address in the requested family", () => {
  const request = makeStunRequest(Buffer.alloc(12, 1));
  assert.equal(request.readUInt16BE(0), 0x0001);
  assert.equal(request.readUInt32BE(4), 0x2112a442);
  const mapped = Buffer.from([0, 0x20, 0, 8, 0, 1, 0, 0, 0, 0, 0, 0]);
  const reply = Buffer.concat([request, mapped]);
  reply.writeUInt16BE(0x0101, 0);
  reply.writeUInt16BE(mapped.length, 2);
  assert.equal(readStunReply(reply, request, "IPv4"), true);
  assert.throws(() => readStunReply(reply, request, "IPv6"), /未回显有效 IPv6 地址/);
  assert.equal(readStunReply(reply, makeStunRequest(Buffer.alloc(12, 2)), "IPv4"), false);
});

test("the UDP client can complete a Binding transaction against a local fixture", async (t) => {
  const server = createSocket("udp4");
  t.after(() => { try { server.close(); } catch {} });
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  server.on("message", (request, peer) => {
    const mapped = Buffer.from([0, 0x20, 0, 8, 0, 1, 0, 0, 0, 0, 0, 0]);
    const reply = Buffer.concat([request, mapped]);
    reply.writeUInt16BE(0x0101, 0);
    reply.writeUInt16BE(mapped.length, 2);
    server.send(reply, peer.port, peer.address);
  });
  const result = await checkStun({ url: `stun:127.0.0.1:${server.address().port}`, stack: "IPv4" });
  assert.deepEqual(result, { state: "ok", note: "UDP Binding 回显 IPv4" });
});

test("a China-only endpoint failing abroad is unverified, not a failure", async () => {
  const results = await checkHealth({
    ipv6: false,
    geo: [],
    probeGroups: {
      domestic: { IPv4: [{ ...probe("https://myip.ipip.net/json", "dual"), region: "cn" }, probe("https://uapis.cn/api", "IPv4")] },
    },
    request: async (url) => new Response("Bad Gateway", { status: 502, headers: { "access-control-allow-origin": "*" } }),
  });
  assert.deepEqual(results.map(({ state }) => state), ["unverified", "fail"]);
  assert.match(results[0].note, /可能受区域限制.*HTTP 502/);
  assert.equal(formatReport(results).failed, 1);
});

test("a regional endpoint returning a successful but malformed echo is a contract failure", async () => {
  const results = await checkHealth({
    ipv6: false,
    geo: [],
    probeGroups: { domestic: { IPv4: ["bad-json", "bad-ip", "wrong-family"].map(name =>
      ({ ...probe(`https://example.test/${name}`, "IPv4"), region: "cn" })) } },
    request: async url => new Response(url.endsWith("bad-json") ? "{" : JSON.stringify({
      ip: url.endsWith("bad-ip") ? "invalid" : "2606:4700::1",
    }), { headers: { "access-control-allow-origin": "*" } }),
  });
  assert.deepEqual(results.map(({ state }) => state), ["fail", "fail", "fail"]);
  assert.match(results[0].note, /不是有效 JSON/);
  assert.match(results[1].note, /没有有效 IP/);
  assert.match(results[2].note, /预期 IPv4，实际回显 IPv6/);
});

test("a China-only endpoint without CORS fails only when its body is a real echo", async () => {
  const ipip = (name) => ({ ...probe(`https://myip.ipip.net/${name}`, "dual"), region: "cn" });
  const results = await checkHealth({
    ipv6: false,
    geo: [],
    probeGroups: { domestic: { IPv4: [ipip("notice"), ipip("echo")] } },
    // Abroad the service sometimes answers 200 with a notice page and no CORS header.
    request: async (url) => new Response(url.endsWith("notice") ? "<html>访问受限</html>" : JSON.stringify({ ip: "203.0.113.9" })),
  });
  assert.deepEqual(results.map(({ state }) => state), ["unverified", "fail"]);
  assert.match(results[0].note, /可能受区域限制.*回显不是 IP 数据/);
  assert.match(results[1].note, /缺少跨域许可/);
});

test("a single IP provider cannot pass health with a prefix or a special address", async () => {
  const results = await checkHealth({
    ipv6: false, geo: [],
    probeGroups: { overseas: { IPv4: ["cidr", "special"].map(key => probe("https://example.test/" + key, "IPv4")) } },
    request: async url => Response.json({ ip: url.endsWith("cidr") ? "45.76.10.0/24" : "198.18.0.7" },
      { headers: { "access-control-allow-origin": "*" } }),
  });
  assert.deepEqual(results.map(row => row.state), ["fail", "fail"]);
});

test("a failed request is asked once more, a broken contract is not", async () => {
  const hits = new Map();
  const results = await checkHealth({
    ipv6: false,
    geo: [],
    probeGroups: { overseas: { IPv4: ["flaky", "down", "no-cors"].map((name) => probe(`https://example.test/${name}`, "IPv4")) } },
    request: async (url) => {
      const name = url.split("/").at(-1);
      hits.set(name, (hits.get(name) ?? 0) + 1);
      if (name === "down" || (name === "flaky" && hits.get(name) === 1)) {
        return new Response("", { status: 429, headers: { "access-control-allow-origin": "*" } });
      }
      return Response.json({ ip: "45.76.10.20" }, { headers: name === "flaky" ? { "access-control-allow-origin": "*" } : {} });
    },
  });
  assert.deepEqual(results.map(({ state }) => state), ["ok", "fail", "fail"]);
  assert.deepEqual([...hits.values()], [2, 2, 1]);
  assert.match(results[0].note, /首次失败：HTTP 429/);
  assert.equal(failureKey(results), "https://example.test/down https://example.test/no-cors");
  assert.match(formatReport(results).text, /<!-- failures: https:\/\/example\.test\/down https:\/\/example\.test\/no-cors -->$/);
});

test("the daily check raises an alarm only when the set of failures changes", () => {
  const report = (key) => `| table |\n\n<!-- failures: ${key} -->`;
  const bot = { login: "github-actions" };
  const issue = (...keys) => ({ number: 40, body: "no marker yet", comments: keys.map((key) => ({ author: bot, body: report(key) })) });
  const act = (key, open) => plan({ report: report(key), crashed: false, issue: open });
  assert.deepEqual(act("a", null), { action: "create", red: true });
  assert.deepEqual(act("a", issue()), { action: "comment", red: true });
  assert.equal(act("a", issue("b", "a")).action, "none");
  assert.equal(act("a", issue("b", "a")).red, false);
  assert.deepEqual(act("a b", issue("a")), { action: "comment", red: true });
  assert.deepEqual(act("none", issue("a")), { action: "close", red: false });
  assert.deepEqual(act("none", null), { action: "none", red: false });
  // A stranger's comment cannot silence a new failure, and a crashed check is never a healthy one.
  const forged = { ...issue("a"), comments: [...issue("a").comments, { author: { login: "someone" }, body: report("b") }] };
  assert.equal(act("b", forged).action, "comment");
  assert.equal(plan({ report: "", crashed: false, issue: null }).red, true);
  assert.equal(plan({ report: report("none"), crashed: true, issue: null }).red, true);
});

test("the daily check runs the whole DNS exit check and keeps a stable key", async () => {
  const list = [{ type: "dns", ip: "8.8.8.8", country: "us", asn: "AS15169 Google LLC" }];
  const run = async (headers) => {
    const urls = [];
    const [result] = await checkHealth({
      dns: dnsExit, geo: [], probeGroups: {},
      request: async (url) => {
        urls.push(url);
        if (url === dnsExit.id.url) return new Response("c079b8b0670a4f31", { headers });
        if (url.endsWith("?json")) return Response.json(list, { headers });
        throw new TypeError("no such host");
      },
    });
    return { result, urls };
  };
  const good = await run({ "access-control-allow-origin": "*" });
  assert.equal(good.result.state, "ok");
  assert.match(good.result.note, /1 台/);
  assert.equal(good.urls.length, 8);
  const bad = await run({});
  assert.equal(bad.result.state, "fail");
  assert.equal(failureKey([bad.result]), "https://bash.ws/id");
});
