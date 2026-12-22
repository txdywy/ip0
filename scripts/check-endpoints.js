// Daily third-party endpoint checks. A runner without IPv6/UDP must not report
// an outage (or a pass) for a path it cannot validate.
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { pathToFileURL } from "node:url";
import { dnsExit, geoProviders, probes } from "../public/endpoints.js";
import { echoAddress, getAddress, isDnsMessage, reservedLabel } from "../public/lib.js";
import { findResolvers } from "../public/probe-runner.js";

const origin = "https://ip0.hackx64.eu.org";
const timeoutMs = 10000; // Same HTTP budget as the page.
const stunTimeoutMs = 4000;
const stunCookie = 0x2112a442;
const routeErrors = new Set(["ENETUNREACH", "EHOSTUNREACH", "EAFNOSUPPORT", "EADDRNOTAVAIL", "ENETDOWN", "EACCES", "EPERM"]);
const timeoutErrors = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);

function errorHasCode(error, codes) {
  if (!error) return false;
  return codes.has(error.code) || errorHasCode(error.cause, codes) || error.errors?.some((item) => errorHasCode(item, codes));
}

export function runnerHasIPv6(interfaces = networkInterfaces()) {
  return Object.values(interfaces).flat().some(({ address, family, internal }) =>
    family === "IPv6" && !internal && /^(?:[23][\da-f]{3}|f[cd][\da-f]{2}):/i.test(address));
}

// Only mismatches observable in a successful reply are definitive for regional services.
class EndpointContractError extends Error {}

async function isEcho(provider, response) {
  try {
    const text = await response.clone().text();
    const data = provider.request === "text" ? text : JSON.parse(text);
    return Boolean(getAddress(provider.read(data).ip));
  } catch {
    return false;
  }
}

async function fetchFor(provider, request) {
  const url = new URL(provider.url);
  if (provider.request === "jsonp") url.searchParams.set("callback", "receiveProbe");
  const requestOrigin = provider.request === "frame" ? "null" : origin;
  const response = await request(url.href, {
    headers: { Origin: requestOrigin, "User-Agent": "ip0-endpoint-check" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  if (provider.request !== "jsonp") {
    const allowed = response.headers.get("access-control-allow-origin");
    if (allowed !== "*" && allowed !== requestOrigin) {
      const missing = `缺少跨域许可（access-control-allow-origin: ${allowed ?? "无"}）`;
      // A China-only service may answer an overseas runner with a block or notice page. Only a
      // genuine IP echo without the header proves the service dropped CORS.
      if (provider.region === "cn" && !await isEcho(provider, response)) throw new Error(`${missing}，且回显不是 IP 数据`);
      throw new EndpointContractError(missing);
    }
  }
  if (provider.request === "bytes") {
    if (!isDnsMessage(response)) throw new EndpointContractError("DNS 响应类型异常");
    return new Uint8Array(await response.arrayBuffer());
  }
  if (["text", "frame"].includes(provider.request)) return response.text();
  if (provider.request === "jsonp") {
    const body = await response.text();
    const wrapped = body.match(/^\s*(?:\/\*\*\/\s*)?receiveProbe\s*\(([\s\S]*)\)\s*;?\s*$/);
    if (!wrapped) throw new EndpointContractError("JSONP 未返回预期回调");
    try {
      return JSON.parse(wrapped[1]);
    } catch {
      throw new EndpointContractError("JSONP 回调参数不是有效 JSON");
    }
  }
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new EndpointContractError("回显不是有效 JSON");
    throw error;
  }
}

export function makeStunRequest(transaction = randomBytes(12)) {
  const request = Buffer.alloc(20);
  request.writeUInt16BE(0x0001, 0);
  request.writeUInt32BE(stunCookie, 4);
  transaction.copy(request, 8);
  return request;
}

// RFC 8489: validate the matching Binding response and mapped address family.
// No need to decode or expose the runner's public address in an issue.
export function readStunReply(message, request, family) {
  if (message.length < 20 || message.readUInt32BE(4) !== stunCookie || !message.subarray(8, 20).equals(request.subarray(8, 20))) return false;
  if (message.readUInt16BE(0) !== 0x0101) throw new Error("STUN 未返回 Binding 成功响应");
  const length = message.readUInt16BE(2);
  if (length % 4 || length !== message.length - 20) throw new Error("STUN 响应长度无效");
  const wanted = family === "IPv6" ? 2 : 1;
  let mapped = false;
  for (let offset = 20; offset < message.length;) {
    const type = message.readUInt16BE(offset);
    const size = message.readUInt16BE(offset + 2);
    const value = offset + 4;
    const next = value + Math.ceil(size / 4) * 4;
    if (next > message.length) throw new Error("STUN 属性长度无效");
    if (type === 0x0020 || type === 0x0001) {
      if (size < 2) throw new Error("STUN 回显地址属性无效");
      const actual = message[value + 1];
      if (size !== (actual === 1 ? 8 : actual === 2 ? 20 : 0)) throw new Error("STUN 回显地址属性无效");
      if (actual === wanted) mapped = true;
    }
    offset = next;
  }
  if (!mapped) throw new Error(`STUN 未回显有效 ${family} 地址`);
  return true;
}

export async function checkStun(provider) {
  const { hostname, port } = new URL(provider.url.replace(/^stun:/, "stun://"));
  const payload = makeStunRequest();
  return new Promise((resolve, reject) => {
    const socket = createSocket(provider.stack === "IPv6" ? "udp6" : "udp4");
    const retries = [];
    let finished = false;
    const timer = setTimeout(() => finish({ state: "unreachable", note: "UDP 探测超时" }), stunTimeoutMs);
    function finish(result, error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      retries.forEach(clearTimeout);
      try { socket.close(); } catch {} // Binding can fail before the socket starts.
      if (error) reject(error);
      else resolve(result);
    }
    function transportError(error) {
      // Missing DNS records alone cannot establish the runner has a usable UDP path.
      if (error.code === "ENOTFOUND" || error.code === "ENODATA") {
        finish({ state: "unreachable", note: "未解析到对应地址族的主机地址" });
      } else {
        finish({ state: "unreachable", note: `UDP 不可达（${error.code ?? "网络错误"}）` });
      }
    }
    socket.on("error", transportError);
    socket.on("message", (message) => {
      try {
        if (readStunReply(message, payload, provider.stack)) finish({ state: "ok", note: `UDP Binding 回显 ${provider.stack}` });
      } catch (error) {
        finish(null, error);
      }
    });
    socket.connect(Number(port), hostname.replace(/^\[|\]$/g, ""), () => {
      if (finished) return;
      const send = () => {
        if (!finished) socket.send(payload, (error) => { if (error) transportError(error); });
      };
      send();
      retries.push(setTimeout(send, 500), setTimeout(send, 1500));
    });
  });
}

export async function runHealthChecks({
  request = globalThis.fetch,
  stun = checkStun,
  ipv6 = runnerHasIPv6(),
  probeGroups = probes,
  geo = geoProviders,
  dns = dnsExit,
  retryMs = 15000,
} = {}) {
  const rows = [];
  const seen = new Set();
  for (const [group, families] of Object.entries(probeGroups)) {
    for (const [family, providers] of Object.entries(families)) {
      for (const provider of providers) {
        // A single HTTP check is sufficient for shared dual-stack endpoints,
        // but an IPv4 UDP success says nothing about IPv6 (or vice versa).
        const key = provider.request === "stun" ? `${provider.url} ${family}` : provider.url;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ name: `${group} ${provider.stack === "dual" ? "双栈" : family}`, url: provider.url, provider });
      }
    }
  }
  for (const provider of geo) rows.push({ name: `归属地 ${provider.host}`, url: provider.url("8.8.8.8"), provider, geo: true });

  // The whole check in miniature: an ID, the names, the list. The row keeps the URL that never changes.
  if (dns) rows.push({ name: `DNS 出口 ${dns.host}`, url: dns.id.url, provider: dns, dns: true });

  async function check({ provider, ...row }) {
    const isStun = provider.request === "stun";
    const family = provider.stack;
    const details = { ...row, isStun, family };
    if (family === "IPv6" && !ipv6) return { ...details, state: "unverified", note: "运行器没有可用的 IPv6 接口" };
    const start = performance.now();
    try {
      if (isStun) {
        const result = await stun(provider);
        return { ...details, ...result, elapsedMs: Math.round(performance.now() - start) };
      }
      const data = await (row.dns
        ? findResolvers(provider, { ask: (step) => fetchFor(step, request), touch: (url) => request(url, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => undefined) })
        : fetchFor(row.geo ? { url: row.url } : provider, request));
      const elapsed = performance.now() - start;
      details.elapsedMs = Math.round(elapsed);
      if (elapsed >= timeoutMs) throw new DOMException("HTTP deadline", "TimeoutError");
      if (row.geo) {
        const { place } = provider.read(data);
        if (!place.some(Boolean)) throw new Error("没有返回地区信息");
        return { ...details, state: "ok", note: place.filter(Boolean).join(" ") };
      }
      if (row.dns) {
        return { ...details, state: "ok", note: `回显 ${data.length} 台 DNS 服务器` };
      }
      let address;
      let ip;
      try {
        ({ ip } = provider.read(data));
        address = echoAddress(provider, ip);
      } catch (error) {
        throw new EndpointContractError(`无法解析回显：${error.message}`);
      }
      if (!address) throw new EndpointContractError(`回显中没有有效 IP：${String(ip).slice(0, 60)}`);
      if (family !== "dual" && family !== address.family) throw new EndpointContractError(`预期 ${family}，实际回显 ${address.family}`);
      if (reservedLabel(address)) throw new EndpointContractError("回显为特殊地址：" + reservedLabel(address));
      return { ...details, state: "ok", note: family === "dual" ? `本次实际使用 ${address.family}（未强制另一地址族）` : address.ip };
    } catch (error) {
      details.elapsedMs = Math.round(performance.now() - start);
      if (!isStun && family === "IPv6") {
        if (errorHasCode(error, routeErrors)) return { ...details, state: "unreachable", note: "运行器报告 IPv6 路由不可达" };
        if (error.name === "TimeoutError" || errorHasCode(error, timeoutErrors)) {
          return { ...details, state: "unreachable", note: "IPv6 请求超时" };
        }
      }
      const reason = error.name === "TimeoutError" ? "请求超时" : error.message;
      if (provider.region === "cn" && !(error instanceof EndpointContractError)) {
        return { ...details, state: "unverified", note: `境外运行器未能验证中国大陆端点（可能受区域限制：${reason}）` };
      }
      return { ...details, state: "fail", note: reason, transient: !(error instanceof EndpointContractError) };
    }
  }
  // One dropped connection or HTTP 429 is not an outage. Ask again once before reporting it; a reply
  // that breaks the page's expectations (no CORS header, wrong format) is reported straight away.
  const results = await Promise.all(rows.map(async (row) => {
    const first = await check(row);
    if (!first.transient) return first;
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    const second = await check(row);
    return second.state === "ok" ? { ...second, note: `${second.note}（首次失败：${first.note}）` } : second;
  }));

  const workingPaths = new Set(results.filter(({ state }) => state === "ok").map(({ isStun, family }) => `${isStun} ${family}`));
  return results.map((row) => {
    if (row.state !== "unreachable") return row;
    const reachable = workingPaths.has(`${row.isStun} ${row.family}`);
    return reachable
      ? { ...row, state: "fail" }
      : { ...row, state: "unverified", note: `${row.note}；未能确认运行器具备该路径` };
  });
}

const icon = { ok: "✅", fail: "❌", unverified: "⚪" };
const cell = (value) => String(value).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");

export const failureKey = (results) => results.filter((row) => row.state === "fail").map((row) => row.url).sort().join(" ") || "none";

export function formatReport(results) {
  const lines = ["| 状态 | 用途 | 端点 | 耗时 | 说明 |", "| --- | --- | --- | ---: | --- |"];
  for (const row of results) lines.push(`| ${icon[row.state]} | ${cell(row.name)} | \`${cell(row.url)}\` | ${row.elapsedMs === undefined ? "—" : row.elapsedMs + " ms"} | ${cell(row.note)} |`);
  const failed = results.filter((row) => row.state === "fail").length;
  const unverified = results.filter((row) => row.state === "unverified").length;
  const passed = results.length - failed - unverified;
  lines.push("", `已通过 ${passed} 项，异常 ${failed} 项，未验证 ${unverified} 项。`);
  // The workflow compares this line with the one in the open issue, so only a change raises an alarm.
  lines.push("", `<!-- failures: ${failureKey(results)} -->`);
  return { text: lines.join("\n"), failed };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { text, failed } = formatReport(await runHealthChecks());
  console.log(text);
  if (failed) process.exitCode = 1;
}
