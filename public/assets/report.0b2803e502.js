import { diagnose, dnsLine, groupResolvers, sameExit } from "./lib.7a0e5ef708.js";
import { extraGroups, groups } from "./endpoints.016e97dc51.js";

export const hostOf = (provider) => provider.host ?? new URL(provider.url).hostname;
export const sampleDescriptions = {
  pending: "正在复测",
  skipped: "此端点只测一次",
  failed: "复测失败",
  changed: "复测返回的地址已变化",
  matched: "复测回显与首次一致",
};

export function notesFor(probe) {
  return [...(probe.result?.extra ?? []), ...probe.notes, ...probe.compareNotes].join("；");
}

// Compared with the results a re-check replaced. An unchanged exit right after switching proxy
// nodes usually means the browser reused its open connections, which pages cannot close.
function changeLine(rows, display) {
  // `previous` is the replaced result, `{}` when that check found nothing, or null when not re-checked.
  const checked = rows.filter((p) => p.previous && p.state !== "loading");
  const changes = checked.map(({ group, family, previous, result }) => {
    const name = `${groups[group]} ${family} `;
    if (!previous.ip) return result ? `${name}新取得 ${display(result.ip)}` : "";
    if (!result) return `${name}这次没有取得结果`;
    return sameExit(result, previous) ? "" : `${name}由 ${display(previous.ip)} 变为 ${display(result.ip)}`;
  }).filter(Boolean);
  if (changes.length) return "与上次检测相比，" + changes.join("，");
  return checked.some((p) => p.result) && !rows.some((p) => p.previous && p.state === "loading")
    ? "与上次检测相比没有变化。如果刚切换过代理节点，浏览器可能还在用旧连接，可在代理软件里断开现有连接，或重开浏览器后再测" : "";
}

export function verdictFor(rows, round, mask, dns) {
  const familyRows = (family) => Object.fromEntries(rows
    .filter((p) => p.family === family && p.round === round)
    .map((p) => [p.group, {
      state: p.state,
      special: p.special,
      country: p.geo?.code,
      result: p.result,
      literalHost: !mask && p.provider?.literal ? hostOf(p.provider) : "",
    }]));
  const [ipv4, ipv6] = [familyRows("IPv4"), familyRows("IPv6")];
  const hide = { hidePlaces: !!mask };
  const lines = diagnose(ipv4, ipv6, mask, hide);
  const country = (group) => ipv4[group]?.country || ipv6[group]?.country;
  const resolved = dns && dnsLine(dns.servers, { domestic: country("domestic"), overseas: country("overseas") }, hide);
  if (resolved) lines.push({ ...resolved, dns: true });
  const change = changeLine(rows.filter((p) => p.round === round), mask ?? ((ip) => ip));
  if (change) lines.push({ tone: "info", text: change });
  const changed = rows.filter(p => p.round === round && p.sample?.state === "changed");
  if (changed.length) {
    const labels = changed.map(p => groups[p.group] + " " + p.family);
    lines.push({ tone: "warn", text: labels.join("、") + " 复测地址变化，以上比较采用首次回显" });
    if (changed.some(p => p.family === "IPv4" && ["domestic", "overseas"].includes(p.group))) lines[0].route = "changed";
  }
  return lines;
}

export const noDns = { state: "idle", servers: [], failure: "" };

// Redaction uses an allowlist: never copy free-form provider data, error notes,
// timestamps, geographic details or endpoint addresses into a shared report.
export function reportText(rows, { round, busy, webrtcEnabled, safe, dns = noDns }) {
  const labels = new Map();
  function alias(ip) {
    if (!labels.has(ip)) labels.set(ip, (ip.includes("/") ? "网段" : "地址") + (labels.size + 1));
    return labels.get(ip);
  }
  const lines = [safe ? "ip0 出口 IP 检测 · 已脱敏（相同代号代表相同回显）"
    : "ip0 出口 IP 检测 · " + new Date().toLocaleString("zh-CN", { hour12: false })];
  if (busy) lines.push("检测仍在进行，以下是当前结果。");
  for (const title of ["IPv4", "IPv6", "更多检测"]) {
    lines.push("", "【" + title + "】");
    for (const p of rows) {
      const extra = extraGroups.includes(p.group);
      if (title !== (extra ? "更多检测" : p.family)) continue;
      const name = groups[p.group] + (extra ? " " + p.family : "") + "：";
      if (p.group === "webrtc" && !webrtcEnabled) lines.push(name + "未启用");
      else if (p.round !== round) lines.push(name + "本轮等待检测");
      else if (!p.result) {
        lines.push(name + (p.state === "loading" ? "检测中" : p.failure));
        if (!safe && p.state === "error") lines.push("  " + notesFor(p));
      } else {
        const { state, ms } = p.sample;
        const sample = sampleDescriptions[state];
        if (safe) {
          lines.push(name + alias(p.result.ip) + (p.special ? "（特殊用途地址）" : "") + " · " + sample);
          continue;
        }
        const geo = p.geo ? (p.geo.flag ? p.geo.flag + " " : "") + p.geo.text : p.geoStatus;
        const detail = [hostOf(p.provider), "首次 " + p.result.latency + " ms",
          state === "matched" ? "复测 " + ms + " ms" : sample];
        lines.push(name + p.result.ip + (geo ? " " + geo : "") + "（" + detail.join("，") + "）");
        if (notesFor(p)) lines.push("  " + notesFor(p));
      }
    }
  }
  const { state, servers } = dns;
  if (state !== "success") lines.push("DNS 出口：" + ({ idle: "未检测", loading: "检测中" }[state] ?? (safe ? "没有测到" : dns.failure)));
  else if (safe) lines.push(`DNS 出口：${servers.length} 台服务器`);
  else for (const { text, flag, ips } of groupResolvers(servers)) lines.push(`DNS 出口：${flag ? flag + " " : ""}${text}（${ips.join("、")}）`);
  const verdict = verdictFor(rows, round, safe ? alias : undefined, dns);
  if (verdict.length) lines.push("", "【诊断】", ...verdict.map(({ text }) => "· " + text));
  return lines.join("\n");
}
