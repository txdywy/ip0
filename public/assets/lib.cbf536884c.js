// Pure helpers shared by the page and the tests. Nothing here touches the DOM.

import { list, t } from "./i18n.a3a69d1099.js";

export function parseIp(value) {
  if (typeof value !== "string") return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    const octets = value.split(".");
    if (octets.every((octet) => Number(octet) <= 255 && String(Number(octet)) === octet)) {
      return { ip: value, family: "IPv4" };
    }
  }
  if (value.includes(":") && /^[\da-f:.]+$/i.test(value)) {
    try {
      const canonical = new URL(`https://[${value}]/`).hostname.slice(1, -1);
      if (!canonical.startsWith("::ffff:")) return { ip: canonical, family: "IPv6" };
    } catch {
      return null;
    }
  }
  return null;
}

// Accepts a single address or a CIDR network such as 203.0.113.0/24.
export function getAddress(value) {
  if (typeof value !== "string") return null;
  const [host, length, extra] = value.trim().split("/");
  if (extra !== undefined) return null;
  const address = parseIp(host);
  if (!address || length === undefined) return address;
  const prefix = Number(length);
  const max = address.family === "IPv4" ? 32 : 128;
  if (!/^\d{1,3}$/.test(length) || prefix > max) return null;
  return { ...address, ip: `${address.ip}/${prefix}`, prefix };
}

export function toBigInt(ip, family) {
  if (family === "IPv4") {
    return ip.split(".").reduce((sum, octet) => (sum << 8n) + BigInt(octet), 0n);
  }
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::")
    ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
    : left;
  return groups.reduce((sum, group) => (sum << 16n) + BigInt(`0x${group || 0}`), 0n);
}

// True when a single address lies inside a network returned by getAddress.
export function contains(network, address) {
  if (network.prefix === undefined || address.prefix !== undefined) return false;
  if (network.family !== address.family) return false;
  const shift = BigInt((network.family === "IPv4" ? 32 : 128) - network.prefix);
  const base = network.ip.split("/")[0];
  return toBigInt(base, network.family) >> shift === toBigInt(address.ip, address.family) >> shift;
}

// Special-purpose ranges worth naming instead of looking up in an IP database.
const reservedRanges = [
  ["10.0.0.0/8", "private"],
  ["172.16.0.0/12", "private"],
  ["192.168.0.0/16", "private"],
  ["100.64.0.0/10", "cgnat"],
  ["127.0.0.0/8", "loopback"],
  ["169.254.0.0/16", "linkLocal"],
  ["198.18.0.0/15", "fakeIp"],
  ["192.0.2.0/24", "documentation"],
  ["198.51.100.0/24", "documentation"],
  ["203.0.113.0/24", "documentation"],
  ["0.0.0.0/8", "reserved"],
  ["224.0.0.0/4", "multicast"],
  ["255.255.255.255/32", "broadcast"],
  ["240.0.0.0/4", "reserved"],
  ["::/128", "unspecified"],
  ["fc00::/7", "ula"],
  ["fe80::/10", "linkLocal"],
  ["ff00::/8", "multicast"],
  ["::1/128", "loopback"],
  ["64:ff9b::/96", "nat64"],
  ["64:ff9b:1::/48", "nat64"],
  ["100::/64", "discard"],
  ["2001:2::/48", "benchmark"],
  ["2001:db8::/32", "documentation"],
  ["3fff::/20", "documentation"],
].map(([cidr, kind]) => [getAddress(cidr), kind]);

// Returns a label in the page's language for private or special-purpose addresses and networks, or "".
export function reservedLabel(address) {
  if (!address) return "";
  const base = getAddress(address.ip.split("/")[0]);
  for (const [range, kind] of reservedRanges) {
    if ((address.prefix === undefined || address.prefix >= range.prefix) && contains(range, base)) return t(`reserved.${kind}`);
  }
  return "";
}

export function cleanParts(parts) {
  const list = (Array.isArray(parts) ? parts : [parts])
    .filter((part) => typeof part === "string" && part.trim())
    .map((part) => part.trim());
  return [...new Set(list)];
}

// Skip a part that an earlier one already covers, e.g. "上海" after "上海市".
export function formatPlace(parts) {
  return cleanParts(parts)
    .filter((part, index, list) => !list.slice(0, index).some((earlier) => earlier.startsWith(part)))
    .join(" ");
}

// Names the probes and databases return most often, plus spellings Intl.DisplayNames lacks.
const countryAliases = {
  中国: "CN", 美国: "US", 日本: "JP", 新加坡: "SG", 韩国: "KR", 德国: "DE", 英国: "GB", 法国: "FR", 加拿大: "CA",
  香港: "HK", 澳门: "MO", 台湾: "TW", 中国香港: "HK", 中国澳门: "MO", 中国台湾: "TW",
  China: "CN", "United States": "US", Japan: "JP", Singapore: "SG", "South Korea": "KR", Germany: "DE",
  "United Kingdom": "GB", France: "FR", Canada: "CA", Netherlands: "NL", Russia: "RU",
  "Hong Kong": "HK", Macau: "MO", Macao: "MO", Taiwan: "TW", Korea: "KR", "Republic of Korea": "KR",
};

// Map country names in Chinese or English (e.g. "中国", "United States") to ISO codes.
let countryNames;
export function countryCode(name) {
  if (typeof name !== "string" || !name.trim()) return "";
  // Common names resolve without building the full 26×26 table of display names.
  const alias = countryAliases[name.trim()];
  if (alias) return alias;
  if (!countryNames) {
    countryNames = new Map();
    try {
      const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      // Withdrawn or non-country codes that share names with current countries.
      const skip = new Set(["BU", "CS", "DD", "EU", "EZ", "FX", "NT", "QO", "SU", "TP", "UN", "YD", "YU", "ZR"]);
      const displays = ["zh-CN", "en"].map((locale) => new Intl.DisplayNames([locale], { type: "region" }));
      for (const a of letters) {
        for (const b of letters) {
          const code = a + b;
          if (skip.has(code)) continue;
          for (const display of displays) {
            const label = display.of(code);
            if (label && label !== code && !countryNames.has(label)) countryNames.set(label, code);
          }
        }
      }
    } catch {
      // Older browsers without Intl.DisplayNames only get the aliases.
    }
  }
  return countryNames.get(name.trim()) ?? "";
}

export function flagEmoji(code) {
  if (typeof code !== "string" || !/^[a-z]{2}$/i.test(code)) return "";
  return String.fromCodePoint(...[...code.toUpperCase()].map((letter) => 0x1f1a5 + letter.charCodeAt(0)));
}

// Response readers. Each returns { ip, details? } from a provider's payload.
export const readIp = ({ ip } = {}) => ({ ip });
export const readUapis = ({ ip, region, isp } = {}) => ({ ip, details: [region, isp] });
export const readIpip = ({ data } = {}) => ({ ip: data?.ip, details: data?.location });

// Google's authoritative DNS echoes the EDNS client subnet it received from
// Google Public DNS, i.e. the address Google saw for this browser, truncated.
const subnetPrefix = "edns0-client-subnet ";
function googleSubnet(value) {
  const subnet = getAddress(value);
  return subnet?.prefix > 0 ? subnet.ip : undefined;
}

export const readGoogle = ({ Answer } = {}) => {
  for (const answer of Array.isArray(Answer) ? Answer : []) {
    if (typeof answer?.data !== "string") continue;
    const record = answer.data.replace(/"/g, "").trim();
    if (!record.startsWith(subnetPrefix)) continue;
    const ip = googleSubnet(record.slice(subnetPrefix.length));
    if (ip) return { ip };
  }
  return { ip: undefined };
};
export const readGoogleWire = (bytes) => {
  const text = new TextDecoder("latin1").decode(bytes);
  for (const [, value] of text.matchAll(/edns0-client-subnet ([\da-f:.]+\/\d+)/gi)) {
    const ip = googleSubnet(value);
    if (ip) return { ip };
  }
  return { ip: undefined };
};

// Cloudflare /cdn-cgi/trace returns key=value lines, e.g. "ip=…", "colo=HKG", "warp=off".
export function readTrace(text) {
  const fields = Object.fromEntries(
    String(text ?? "").split("\n").map((line) => line.trim().split("=")).filter(([key, value]) => key && value !== undefined),
  );
  return {
    ip: fields.ip,
    extra: [
      fields.colo ? t("trace.colo", { colo: fields.colo }) : "",
      fields.warp === "off" ? t("trace.warpOff") : fields.warp ? t("trace.warp", { value: fields.warp }) : t("trace.warpUnknown"),
      fields.gateway === "off" ? t("trace.gatewayOff") : fields.gateway ? t("trace.gateway", { value: fields.gateway }) : t("trace.gatewayUnknown"),
    ],
  };
}

export const readText = (text) => ({ ip: String(text ?? "").trim() });

export function readIpwho({ success, message, country, country_code, region, city, connection = {} } = {}) {
  if (success === false) throw new Error(message || t("err.lookup"));
  return {
    code: country_code,
    place: [country, region, city],
    network: [connection.org || connection.isp, connection.asn ? `AS${connection.asn}` : ""],
  };
}

export function readIpapi({ error, country, region, city, company, asn } = {}) {
  if (error) throw new Error(error);
  const [number, ...name] = typeof asn === "string" ? asn.split(" ") : [];
  return {
    code: countryCode(country),
    place: [country, region, city],
    network: [typeof company === "object" ? company?.name : company || name.join(" "), number],
  };
}

// Follow-up samples use tighter thresholds than single requests.
export function speedOf(ms, followUp = true) {
  const [fast, medium] = followUp ? [150, 500] : [400, 1200];
  return ms < fast ? "fast" : ms < medium ? "medium" : "slow";
}

// WebRTC STUN gathering returns every server-reflexive address; each row keeps its family.
export function readStun(family) {
  return (addresses = []) => {
    const ip = addresses.find((value) => getAddress(value)?.family === family);
    if (!ip) throw new Error(addresses.length ? t("err.stunOther") : t("err.stunNone"));
    return { ip };
  };
}

// Compare observed IPv4 exits, plus WebRTC against the HTTP exits of each family.
export function diagnose(rows, ipv6 = {}) {
  const ok = (group) => rows[group]?.state === "success" && rows[group].result;
  const pending = (group) => !rows[group]?.state || rows[group].state === "loading";
  const lines = [];
  const domesticName = t("group.domestic");
  const overseasName = t("group.overseas");

  if (ok("domestic") && ok("overseas")) {
    const same = ok("domestic").ip === ok("overseas").ip;
    lines.push({ tone: "info", text: t(same ? "diag.same" : "diag.different") });
  } else if (pending("domestic") || pending("overseas")) {
    lines.push({ tone: "info", text: t("diag.pending") });
  } else {
    const which = ok("domestic") ? "overseas" : ok("overseas") ? "domestic" : "both";
    lines.push({ tone: "warn", text: t("diag.missing", { which: t(`diag.which.${which}`) }) });
  }

  const google = ok("google");
  if (google) {
    const via = rows.google.literalHost ? t("diag.googleVia", { host: rows.google.literalHost }) : "";
    const peers = [[domesticName, ok("domestic")], [overseasName, ok("overseas")]].filter(([, result]) => result);
    const matches = peers.filter(([, result]) => contains(google, result)).map(([label]) => label);
    if (matches.length) {
      lines.push({ tone: "info", text: t("diag.googleIn", { groups: list(matches), via }) });
    } else if (peers.length) {
      lines.push({ tone: "info", text: t("diag.googleOut", { groups: list(peers.map(([label]) => label)), via }) });
    }
  } else if (rows.google?.state === "error") {
    lines.push({ tone: "info", text: t("diag.googleNone") });
  }

  for (const [group, label] of [["aws", "AWS"], ["cloudflare", "Cloudflare"]]) {
    if (!ok(group)) continue;
    const ip = ok(group).ip;
    const matches = [[domesticName, ok("domestic")], [overseasName, ok("overseas")]]
      .filter(([, result]) => result?.ip === ip)
      .map(([name]) => name);
    if (matches.length) {
      lines.push({ tone: "info", text: t("diag.peerSame", { label, groups: list(matches) }) });
    } else if (ok("domestic") && ok("overseas")) {
      lines.push({ tone: "info", text: t("diag.peerDifferent", { label }) });
    }
  }

  for (const [family, familyRows] of [["IPv4", rows], ["IPv6", ipv6]]) {
    const { webrtc, domestic, overseas } = familyRows;
    if (webrtc?.state === "error") {
      lines.push({ tone: "info", text: t("diag.webrtcNone", { family }) });
    } else if (webrtc?.state === "success") {
      const { ip } = webrtc.result;
      const matches = [["domestic", domestic], ["overseas", overseas]]
        .filter(([, row]) => row?.state === "success" && row.result.ip === ip)
        .map(([group]) => group);
      const domesticOnly = matches.length === 1 && matches[0] === "domestic" && overseas?.state === "success";
      const comparison = matches.length ? t("diag.webrtcMatch", { groups: list(matches.map((group) => t(`group.${group}`))) }) : "";
      lines.push({ tone: domesticOnly ? "warn" : "info", text: t("diag.webrtcEcho", { family, ip, comparison }) });
    }
  }
  return lines;
}
