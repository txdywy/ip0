import assert from "node:assert/strict";
import test from "node:test";
import { reportText } from "../public/report.js";
import { getAddress } from "../public/lib.js";

function row(group, ip, family = "IPv4") {
  return { group, family, round: 2, state: "success",
    provider: { url: "https://example.test/" },
    result: { ...getAddress(ip), latency: 20, extra: ["secret " + ip] },
    geo: { text: "secret location" }, sample: { state: "changed" },
    notes: ["secret note " + ip], compareNotes: [] };
}
const options = { round: 2, webrtcEnabled: true, busy: false };

test("redaction builds a safe report from structured fields, with stable per-report aliases", () => {
  const rows = [row("domestic", "8.8.4.4"), row("overseas", "8.8.8.8"),
    row("google", "8.8.4.0/24"), row("webrtc", "8.8.4.4"),
    row("webrtc", "2606:4700::a", "IPv6")];
  const safe = reportText(rows, {...options, safe: true});
  assert.doesNotMatch(safe, /secret|example|8\.8\.|2606|20 ms/);
  assert.match(safe, /国内：地址1/);
  assert.match(safe, /海外：地址2/);
  assert.match(safe, /Google：网段3/);
  assert.match(safe, /STUN 回显 地址1，与国内检测出口一致/);
  assert.match(safe, /复测返回的地址已变化/);
  const full = reportText(rows, options);
  assert.match(full, /secret location/);
  assert.match(full, /secret note 8\.8\.4\.4/);
  assert.match(full, /20 ms/);
});

test("queued rows are omitted and lookup and repeat states remain explicit", () => {
  const stale = {...row("aws", "9.9.9.9"), round: 1};
  const current = {...row("domestic", "8.8.8.8"), geo: null, geoStatus: "正在查询归属地", sample: { state: "pending" }};
  const pending = reportText([stale, current], options);
  assert.match(pending, /AWS IPv4：本轮等待检测/);
  assert.doesNotMatch(pending, /9\.9\.9\.9/);
  assert.match(pending, /正在查询归属地.*正在复测/);
  current.geoStatus = "归属地查询失败";
  current.sample = { state: "failed" };
  assert.match(reportText([current], options), /归属地查询失败.*复测失败/);
});

test("a re-check lists what changed, or hints at reused connections when nothing did", () => {
  const now = (group, ip, before) => ({ ...row(group, ip), sample: { state: "matched", ms: 5 }, previous: before && getAddress(before) });
  const rows = [now("domestic", "8.8.4.4", "8.8.4.4"), now("overseas", "8.8.8.8", "9.9.9.9"), now("google", "8.8.4.0/24", null)];
  const full = reportText(rows, options);
  assert.match(full, /与上次检测相比，海外 IPv4 由 9\.9\.9\.9 变为 8\.8\.8\.8$/);
  assert.doesNotMatch(reportText(rows, { ...options, safe: true }), /\d\.\d\.\d/);
  rows[1].previous = rows[1].result;
  assert.match(reportText(rows, options), /没有变化.*旧连接/);
  rows[1].state = "loading";
  assert.doesNotMatch(reportText(rows, options), /与上次/);
  assert.doesNotMatch(reportText([row("domestic", "8.8.4.4")], options), /与上次/);
  // A blocked endpoint that answers after switching on a proxy is a change, even if the rest is the same.
  rows[1].state = "success";
  rows[1].previous = {};
  assert.match(reportText(rows, options), /与上次检测相比，海外 IPv4 新取得 8\.8\.8\.8$/);
  Object.assign(rows[1], { previous: rows[1].result, result: null, state: "error", failure: "未测到 IP" });
  assert.match(reportText(rows, options), /与上次检测相比，海外 IPv4 这次没有取得结果$/);
});

test("the report lists the DNS exits, only as a count when redacted", () => {
  const rows = [row("domestic", "8.8.4.4"), row("overseas", "8.8.8.8")];
  rows[0].geo = { text: "secret home", code: "CN" };
  rows[1].geo = { text: "secret away", code: "US" };
  assert.match(reportText(rows, options), /DNS 出口：未检测/);
  const servers = [{ ...getAddress("9.9.9.9"), code: "CN", network: "secret resolver" }, { ...getAddress("8.8.4.4"), code: "CN", network: "secret resolver" }];
  const dns = { state: "success", servers, failure: "" };
  const full = reportText(rows, { ...options, dns });
  assert.match(full, /DNS 出口：🇨🇳 中国 · secret resolver（9\.9\.9\.9、8\.8\.4\.4）\n/);
  assert.match(full, /DNS 服务器在中国，海外出口在美国/);
  const safe = reportText(rows, { ...options, dns, safe: true });
  assert.match(safe, /DNS 出口：2 台服务器\n/);
  assert.match(safe, /可能没有经过代理解析/);
  assert.doesNotMatch(safe, /secret|中国|美国|9\.9\.9/);
  // The failure text names the service and carries timings, so only the full report may quote it.
  const failed = { ...options, dns: { state: "error", servers: [], failure: "没有测到（host.test：网络失败（0.4 s））" } };
  assert.match(reportText(rows, failed), /DNS 出口：没有测到（host\.test：网络失败（0\.4 s））/);
  assert.match(reportText(rows, { ...failed, safe: true }), /DNS 出口：没有测到\n/);
});
