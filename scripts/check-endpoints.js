// Daily health check for the third-party endpoints the page depends on.
// For each probe it checks the HTTP status, the CORS header a browser needs,
// and that the body still parses into an address. Prints a Markdown report and
// exits 1 when anything that can be checked from here is broken.
//
// Skipped: STUN (UDP), IPv6-only hosts and IPv6 literals (CI runners usually
// lack IPv6). JSONP is checked for a 200 response without CORS.

import { geoProviders, probes } from "../public/endpoints.js";
import { getAddress } from "../public/lib.js";

const origin = "https://ip0.hackx64.eu.org";
const timeoutMs = 15000;

async function fetchFor(provider) {
  const url = provider.request === "jsonp" ? `${provider.url}?callback=receiveProbe` : provider.url;
  const requestOrigin = provider.request === "frame" ? "null" : origin;
  const response = await fetch(url, {
    headers: { Origin: requestOrigin, "User-Agent": "ip0-endpoint-check" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  if (provider.request !== "jsonp") {
    const allowed = response.headers.get("access-control-allow-origin");
    if (allowed !== "*" && allowed !== requestOrigin) throw new Error(`缺少跨域许可（access-control-allow-origin: ${allowed ?? "无"}）`);
  }
  if (provider.request === "bytes") return new Uint8Array(await response.arrayBuffer());
  if (["text", "frame", "jsonp"].includes(provider.request)) return response.text();
  return response.json();
}

async function check(provider) {
  if (provider.request === "stun") return { state: "skip", note: "STUN 走 UDP" };
  if (provider.stack === "IPv6") return { state: "skip", note: "只有 IPv6" };
  const data = await fetchFor(provider);
  if (provider.request === "jsonp") return { state: "ok", note: "JSONP 可访问" };
  const { ip } = provider.read(data);
  const address = getAddress(ip);
  if (!address) throw new Error(`回显中没有有效 IP：${String(ip).slice(0, 60)}`);
  if (provider.stack !== "dual" && provider.stack !== address.family) {
    throw new Error(`预期 ${provider.stack}，实际回显 ${address.family}`);
  }
  return { state: "ok", note: address.ip };
}

const rows = [];
const seen = new Set();
for (const [group, families] of Object.entries(probes)) {
  for (const [family, providers] of Object.entries(families)) {
    for (const provider of providers) {
      if (seen.has(provider.url)) continue;
      seen.add(provider.url);
      rows.push({ name: `${group} ${family}`, url: provider.url, run: () => check(provider) });
    }
  }
}
for (const provider of geoProviders) {
  rows.push({
    name: `归属地 ${provider.host}`,
    url: provider.url("8.8.8.8"),
    run: async () => {
      const data = await fetchFor({ url: provider.url("8.8.8.8") });
      const { place } = provider.read(data);
      if (!place.some(Boolean)) throw new Error("没有返回地区信息");
      return { state: "ok", note: place.filter(Boolean).join(" ") };
    },
  });
}

const results = await Promise.all(rows.map(async (row) => {
  try {
    return { ...row, ...(await row.run()) };
  } catch (error) {
    return { ...row, state: "fail", note: error.name === "TimeoutError" ? "请求超时" : error.message };
  }
}));

const icon = { ok: "✅", fail: "❌", skip: "⏭️" };
console.log("| 状态 | 用途 | 端点 | 说明 |\n| --- | --- | --- | --- |");
for (const row of results) console.log(`| ${icon[row.state]} | ${row.name} | \`${row.url}\` | ${row.note.replace(/\|/g, "\\|")} |`);
const failed = results.filter((row) => row.state === "fail");
console.log(`\n${failed.length ? `${failed.length} 个端点异常。` : "全部可检查的端点正常。"}`);
if (failed.length) process.exitCode = 1;
