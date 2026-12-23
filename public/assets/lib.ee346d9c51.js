// Pure helpers shared by the page and the tests. Nothing here touches the DOM.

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

// Browser and health check must agree on which type of reply can win a race.
export function echoAddress(provider, value) {
  const address = getAddress(value);
  if (!address) return null;
  return (provider.kind === "subnet" ? address.prefix > 0 : address.prefix === undefined) ? address : null;
}

export function isDnsMessage(response) {
  return /^application\/dns-message(?:\s*;|$)/i.test(response.headers.get("content-type")?.trim() ?? "");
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
  ["10.0.0.0/8", "内网地址"],
  ["172.16.0.0/12", "内网地址"],
  ["192.168.0.0/16", "内网地址"],
  ["100.64.0.0/10", "运营商级 NAT 地址（CGNAT）"],
  ["127.0.0.0/8", "本机回环地址"],
  ["169.254.0.0/16", "链路本地地址"],
  ["198.18.0.0/15", "基准测试网段，常见于代理软件的 fake-ip"],
  ["192.0.2.0/24", "文档示例地址"],
  ["198.51.100.0/24", "文档示例地址"],
  ["203.0.113.0/24", "文档示例地址"],
  ["0.0.0.0/8", "保留地址"],
  ["224.0.0.0/4", "组播地址"],
  ["255.255.255.255/32", "广播地址"],
  ["240.0.0.0/4", "保留地址"],
  ["::/128", "未指定地址"],
  ["fc00::/7", "内网地址（ULA）"],
  ["fe80::/10", "链路本地地址"],
  ["ff00::/8", "组播地址"],
  ["::1/128", "本机回环地址"],
  ["64:ff9b::/96", "NAT64 转换地址"],
  ["64:ff9b:1::/48", "NAT64 转换地址"],
  ["100::/64", "丢弃地址"],
  ["2001:2::/48", "基准测试网段"],
  ["2001:db8::/32", "文档示例地址"],
  ["3fff::/20", "文档示例地址"],
].map(([cidr, label]) => [getAddress(cidr), label]);

// Returns a label for private or special-purpose addresses and networks, or "".
export function reservedLabel(address) {
  if (!address) return "";
  const base = getAddress(address.ip.split("/")[0]);
  for (const [range, label] of reservedRanges) {
    if ((address.prefix === undefined || address.prefix >= range.prefix) && contains(range, base)) return label;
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

// Domestic databases file Hong Kong, Macau and Taiwan under 中国 ("中国 香港 …" or ["中国", "香港", …]).
// Exits there are common for proxies and are not mainland addresses, so read the second part too.
export function countryOfDetails(details) {
  const [country, region = ""] = cleanParts(details).join(" ").split(/\s+/);
  const code = countryCode(country);
  return (code === "CN" && ["香港", "澳门", "台湾"].find((name) => region.startsWith(name)) && countryCode(region.slice(0, 2))) || code;
}

export function countryLabel(code) {
  // Firefox before 86 has no Intl.DisplayNames; the first alias of a code is its Chinese name.
  if (code === "HK" || code === "MO") return code === "HK" ? "中国香港" : "中国澳门";
  try {
    return new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(code);
  } catch {
    return Object.keys(countryAliases).find((name) => countryAliases[name] === code) ?? code;
  }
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

const echoName = "o-o.myaddr.l.google.com";
function subnetTxt(record) {
  if (record.startsWith(subnetPrefix)) return googleSubnet(record.slice(subnetPrefix.length));
}

export function readGoogle({ Status, TC, Answer } = {}) {
  if (Status !== 0 || TC || !Array.isArray(Answer)) return {};
  for (const answer of Answer) {
    if (answer?.type !== 16 || typeof answer.data !== "string") continue;
    if (answer.name && String(answer.name).toLowerCase().replace(/\.$/, "") !== echoName) continue;
    const ip = subnetTxt(answer.data.trim().replace(/^"([^"]*)"$/, "$1"));
    if (ip) return { ip };
  }
  return {};
}

// Read only IN/TXT answers for our exact DoH question. A URL or a notice
// containing subnet-like text is not a DNS answer. Compression pointers must
// point backward; cap both expanded name length and traversal work.
export function readGoogleWire(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > 65535) return {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (i) => view.getUint16(i);
  function name(start) {
    let pos = start, end, length = 0;
    const labels = [];
    for (let steps = 0; steps < 128; steps++) {
      const size = view.getUint8(pos++);
      if (!size) return { value: labels.join(".").toLowerCase(), end: end ?? pos };
      if ((size & 0xc0) === 0xc0) {
        const target = ((size & 63) << 8) | view.getUint8(pos++);
        if (target < 12 || target >= pos - 2) break;
        end ??= pos;
        pos = target;
      } else {
        length += 1 + size;
        if (size > 63 || length > 254 || pos + size > bytes.length) break;
        const label = String.fromCharCode(...bytes.subarray(pos, pos + size));
        if (label.includes(".")) break;
        labels.push(label);
        pos += size;
      }
    }
    throw new RangeError("Invalid DNS name");
  }
  try {
    // The query uses ID 0. Require a standard response without truncation or DNS errors.
    if (u16(0) || (u16(2) & 0xfa0f) !== 0x8000 || u16(4) !== 1) return {};
    const question = name(12);
    if (question.value !== echoName || u16(question.end) !== 16 || u16(question.end + 2) !== 1) return {};
    let pos = question.end + 4, ip;
    const answers = u16(6), total = answers + u16(8) + u16(10);
    for (let i = 0; i < total; i++) {
      const owner = name(pos);
      pos = owner.end;
      const type = u16(pos), klass = u16(pos + 2);
      const end = pos + 10 + u16(pos + 8);
      if (end > bytes.length || (type === 41 && bytes[pos + 4] !== 0)) return {};
      pos += 10;
      if (i < answers && type === 16 && klass === 1 && owner.value === echoName) {
        let record = "";
        while (pos < end) {
          const size = bytes[pos++];
          if (pos + size > end) return {};
          record += String.fromCharCode(...bytes.subarray(pos, pos + size));
          pos += size;
        }
        ip ??= subnetTxt(record);
      }
      pos = end;
    }
    return pos === bytes.length ? { ip } : {};
  } catch (error) {
    if (error instanceof RangeError) return {};
    throw error;
  }
}

// Cloudflare /cdn-cgi/trace returns key=value lines, e.g. "ip=…", "colo=HKG", "warp=off".
export function readTrace(text) {
  const fields = Object.fromEntries(
    String(text ?? "").split("\n").map((line) => line.trim().split("=")).filter(([key, value]) => key && value !== undefined),
  );
  return {
    ip: fields.ip,
    extra: [
      fields.colo ? `Cloudflare 节点 ${fields.colo}` : "",
      fields.warp === "off" ? "WARP 关闭" : fields.warp ? `WARP ${fields.warp}` : "WARP 未知",
      fields.gateway === "off" ? "Zero Trust 网关关闭" : fields.gateway ? `Zero Trust 网关 ${fields.gateway}` : "Zero Trust 网关未知",
    ],
  };
}

// A list of { ip, country: "us", asn: "AS15169 Google LLC", type }; besides the resolvers ("dns") it holds
// the visitor's own address and a conclusion.
export const readBashws = (list) => (Array.isArray(list) ? list : []).flatMap((entry) => {
  const address = entry?.type === "dns" ? parseIp(entry.ip) : null;
  if (!address) return [];
  const [, number, name] = String(entry.asn ?? "").match(/^(AS\d+)\s*(.*)$/) ?? [];
  return [{
    ...address,
    code: /^[a-z]{2}$/i.test(entry.country ?? "") ? entry.country.toUpperCase() : "",
    network: cleanParts([name || entry.org, number]).join(" · "),
  }];
});

// A public DNS service answers from a dozen addresses at once; what matters is whose and where they are.
export function groupResolvers(servers) {
  const found = new Map();
  for (const { ip, family, code, network } of servers) {
    const special = reservedLabel({ ip, family });
    const text = special || [code && countryLabel(code), network].filter(Boolean).join(" · ") || "归属地未知";
    if (!found.has(text)) found.set(text, { text, flag: special ? "" : flagEmoji(code), ips: [] });
    found.get(text).ips.push(ip);
  }
  return [...found.values()];
}

export const readText = (text) => ({ ip: String(text ?? "").trim() });

export function readIpwho({ success, message, country, country_code, region, city, connection = {} } = {}) {
  if (success === false) throw new Error(message || "查询失败");
  return {
    code: country_code,
    // Some cities come with their county in brackets, e.g. "凱恩鎮區 (愛荷華州波特瓦特米縣)".
    place: [country, region, typeof city === "string" ? city.replace(/\s*[(（].*$/, "") : city],
    network: [connection.org || connection.isp, connection.asn ? `AS${connection.asn}` : ""],
  };
}

// ipapi.is has answered both flat fields and nested `location` / `asn` objects. Accept either.
export function readIpapi({ error, country, region, city, company, asn, location } = {}) {
  if (error) throw new Error(error);
  const place = location && typeof location === "object" ? location : {};
  const name = country ?? place.country;
  const [number, ...rest] = typeof asn === "string" ? asn.split(" ")
    : asn && typeof asn === "object" && asn.asn ? [`AS${asn.asn}`, asn.org ?? ""] : [];
  const owner = company && typeof company === "object" ? company.name : company;
  return {
    code: place.country_code ? String(place.country_code).toUpperCase() : countryCode(name),
    place: [name, region ?? place.state ?? place.region, city ?? place.city],
    network: [owner || rest.join(" "), number],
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
    if (!ip) throw new Error(addresses.length ? `STUN 只回显了其他地址族` : "STUN 无回显，UDP 可能被禁用或被拦截");
    return { ip };
  };
}

// One interface keeps its /64 while the browser rotates temporary addresses.
export const sameExit = (a, b) => a.ip === b.ip
  || (a.family === "IPv6" && b.family === "IPv6" && a.prefix === undefined && b.prefix === undefined && toBigInt(a.ip, "IPv6") >> 64n === toBigInt(b.ip, "IPv6") >> 64n);

// What the IP databases say about where both exits are. `hidePlaces` keeps names out of redacted reports.
function placeLine(domestic, overseas, same, hidePlaces) {
  if (!domestic || !overseas) return "";
  const name = (code) => (hidePlaces ? "" : countryLabel(code));
  if (same) {
    if (domestic !== overseas || hidePlaces) return "";
    return overseas === "CN" ? "海外服务看到的也是中国大陆地址，这次海外访问没有经过境外代理"
      : `国内服务看到的也是${name(domestic)}的地址。如果你人在中国大陆，说明国内网站也走了代理（全局代理）`;
  }
  if (domestic === overseas) {
    return overseas === "CN" && !hidePlaces ? "按归属地库，两个出口都在中国大陆，海外访问没有经过境外代理，出口不同可能是运营商有多个出口"
      : `按归属地库，两个出口都在${name(domestic) || "同一国家或地区"}，可能是运营商的多个出口，也可能是同地区的代理`;
  }
  if (hidePlaces) return "按归属地库，两个出口在不同的国家或地区";
  return `按归属地库，国内出口在${name(domestic)}，海外出口在${name(overseas)}` + (domestic === "CN" ? "：国内流量留在境内，海外流量走了境外线路，分流已生效" : "");
}

// Where the resolvers are compared with where overseas sites see the visitor. A resolver back in the
// mainland, or beside the domestic exit, while overseas traffic leaves elsewhere means that somebody at
// home still sees the names. Other mismatches are normal: public DNS answers from a nearby node.
export function dnsLine(servers, { domestic, overseas }, { hidePlaces = false } = {}) {
  const codes = servers.map(({ code }) => code).filter(Boolean);
  if (!codes.length || !overseas) return null;
  const names = [...new Set(codes)].map(countryLabel).join("、");
  const abroad = countryLabel(overseas);
  const home = codes.filter((code) => code !== overseas && (code === "CN" || code === domestic));
  if (home.length) {
    const some = home.length < codes.length ? "部分 " : "";
    return { tone: "warn", text: hidePlaces ? `${some}DNS 服务器和海外出口不在同一个国家或地区，海外网站的域名可能没有经过代理解析`
      : `${some}DNS 服务器在${[...new Set(home)].map(countryLabel).join("、")}，海外出口在${abroad}：海外网站的域名可能没有经过代理解析，这些服务器能看到你打开了哪些网站` };
  }
  if (codes.every((code) => code === overseas)) {
    return { tone: "info", text: hidePlaces ? "DNS 服务器和海外出口在同一个国家或地区" : `DNS 服务器和海外出口都在${names}` };
  }
  return { tone: "info", text: hidePlaces ? "DNS 服务器和海外出口在不同的国家或地区，公共 DNS 常用就近的节点，不代表有问题"
    : `DNS 服务器在${names}，海外出口在${abroad}。公共 DNS 常用就近的节点，不代表有问题` };
}

// What a WebRTC address means next to the page's own exits. Proxies often carry TCP only, and any site
// can ask for this address. `domestic`, `overseas` and `webrtc` are rows; `known` returns a row's public
// address. `abroad` is where overseas sites see the visitor, taken from IPv4 when this family has no exit.
function webrtcNote({ domestic, overseas, webrtc }, known, family, abroad, hidePlaces) {
  const address = webrtc.result;
  const [home, away] = [known(domestic), known(overseas)];
  const matches = [["国内", home], ["海外", away]].filter(([, exit]) => exit && sameExit(exit, address)).map(([label]) => label);
  // Two exits in one country may just be one carrier's address pool, which leaks nothing.
  const onePlace = domestic?.country && domestic.country === overseas?.country;
  if (matches.length === 1 && matches[0] === "国内" && away) {
    return { tone: onePlace ? "info" : "warn", note: "与国内检测出口一致" + (onePlace ? "" : "，与海外出口不同：海外网站可以通过 WebRTC 看到这个地址") };
  }
  if (matches.length) return { tone: "info", note: `与${matches.join("、")}检测出口一致` };
  const unseen = domestic?.state === "error" && overseas?.state === "error";
  if (((home && away) || unseen) && webrtc.country && abroad) {
    const lead = unseen ? `网页请求没有测到 ${family} 出口` : "与国内、海外检测出口均不同";
    if (webrtc.country === abroad) {
      return { tone: "info", note: `${lead}，但按归属地库，它和海外出口${hidePlaces ? "在同一个国家或地区" : `都在${countryLabel(abroad)}`}` };
    }
    return { tone: "warn", note: (hidePlaces ? "按归属地库，它和海外出口不在同一个国家或地区"
      : `按归属地库，它在${countryLabel(webrtc.country)}，海外出口却在${countryLabel(abroad)}`) + "：WebRTC 没有走同一条线路，海外网站可以通过它看到这个地址" };
  }
  // The place is unknown, or still being looked up.
  if (home && away) {
    // One exit abroad for everything looks like a global proxy, which this address did not go through.
    const outside = sameExit(home, away) && onePlace && overseas.country !== "CN";
    return { tone: outside ? "warn" : "info", note: "与国内、海外检测出口均不同。如果这是你的本地宽带地址，说明 WebRTC 没有经过代理，网站可以看到它" };
  }
  if (unseen) {
    return { tone: "warn", note: `网页请求却没有测到 ${family} 出口：代理可能没有接管 ${family}，网站可以通过 WebRTC 看到这个地址` };
  }
  return { tone: "info", note: "缺少可比的公网出口" };
}

// Compare observed exits of each family, plus WebRTC against the HTTP exits.
export function diagnose(rows, ipv6 = {}, display = (ip) => ip, { hidePlaces = false } = {}) {
  const comparable = (row) => {
    if (row?.state !== "success" || !row.result) return;
    if (!(row.special ?? reservedLabel(row.result))) return row.result;
  };
  const ok = (group) => comparable(rows[group]);
  const pending = (group) => !rows[group]?.state || rows[group].state === "loading";
  const lines = [];

  if (ok("domestic") && ok("overseas")) {
    const same = ok("domestic").ip === ok("overseas").ip;
    lines.push({ route: same ? "same" : "different", tone: "info", text: same ? "国内和海外检测使用同一个出口" : "国内和海外检测使用不同出口" });
    const place = placeLine(rows.domestic.country, rows.overseas.country, same, hidePlaces);
    if (place) lines.push({ tone: "info", text: place });
  } else if (["domestic", "overseas"].some((key) => rows[key]?.state === "success" && !ok(key))) {
    lines.push({ tone: "warn", text: "检测到特殊用途地址，无法判断公网出口是否一致" });
  } else if (pending("domestic") || pending("overseas")) {
    lines.push({ route: "pending", tone: "info", text: "正在检测国内和海外出口…" });
  } else {
    lines.push({ tone: "warn", text: `${ok("domestic") ? "海外" : ok("overseas") ? "国内" : "国内和海外"}出口未测到，暂时无法判断分流` });
  }

  const google = ok("google");
  if (google) {
    const via = rows.google.literalHost ? `（经 ${rows.google.literalHost} 按 IP 测得）` : "";
    const peers = [["国内", ok("domestic")], ["海外", ok("overseas")]].filter(([, result]) => result);
    const matches = peers.filter(([, result]) => contains(google, result)).map(([label]) => label);
    if (matches.length) {
      lines.push({ tone: "info", text: `${matches.join("、")}出口落在 Google DNS 回显网段内${via}` });
    } else if (peers.length) {
      lines.push({ tone: "info", text: `${peers.map(([label]) => label).join("、")}出口未落在 Google DNS 回显网段内${via}` });
    }
  } else if (rows.google?.state === "error") {
    lines.push({ tone: "info", text: "未取得 Google DNS 回显网段" + (rows.overseas?.country === "CN" && !hidePlaces ? "。中国大陆直连通常访问不到 Google，属于正常情况" : "") });
  }

  for (const [group, label] of [["aws", "AWS"], ["cloudflare", "Cloudflare"]]) {
    if (!ok(group)) continue;
    const ip = ok(group).ip;
    const matches = [["国内", ok("domestic")], ["海外", ok("overseas")]]
      .filter(([, result]) => result?.ip === ip)
      .map(([name]) => name);
    if (matches.length) {
      lines.push({ tone: "info", text: `${label} 与${matches.join("、")}检测使用同一个出口` });
    } else if (ok("domestic") && ok("overseas")) {
      lines.push({ tone: "info", text: `${label} 与国内、海外检测使用不同出口` });
    }
  }

  // IPv6 often bypasses a proxy that only handles IPv4, which the IPv4 comparison cannot show.
  const v6 = (group) => comparable(ipv6[group]);
  if (v6("domestic") && v6("overseas")) {
    const split = ok("domestic") && ok("overseas") && ok("domestic").ip !== ok("overseas").ip
      // Two exits in one country, or in unknown places, may just be one carrier's address pool.
      && rows.domestic.country && rows.overseas.country && rows.domestic.country !== rows.overseas.country;
    if (!sameExit(v6("domestic"), v6("overseas"))) lines.push({ tone: "info", text: "IPv6 的国内和海外检测使用不同出口" });
    else if (split) lines.push({ tone: "warn", text: "IPv4 分了出口，IPv6 的国内和海外却是同一个出口：访问支持 IPv6 的网站时，流量可能绕开分流规则" });
    else lines.push({ tone: "info", text: "IPv6 的国内和海外检测使用同一个出口" });
  } else if ((ok("domestic") || ok("overseas")) && ["domestic", "overseas", "google"].every((group) => ipv6[group]?.state === "error")
    && !Object.values(ipv6).some((row) => row?.state === "success")) {
    lines.push({ tone: "info", text: "没有检测到 IPv6，当前网络或代理可能只支持 IPv4" });
  }

  for (const [family, familyRows] of [["IPv4", rows], ["IPv6", ipv6]]) {
    const { webrtc } = familyRows;
    if (webrtc?.state === "error") {
      lines.push({ tone: "info", text: `WebRTC ${family} 未验证：未取得 STUN 回显` });
    } else if (webrtc?.state === "success") {
      const { ip } = webrtc.result;
      if (!comparable(webrtc)) {
        lines.push({ tone: "warn", text: `WebRTC ${family} STUN 回显 ${display(ip)}，特殊用途地址不参与公网比较` });
        continue;
      }
      const { tone, note } = webrtcNote(familyRows, comparable, family, familyRows.overseas?.country || rows.overseas?.country, hidePlaces);
      lines.push({ tone, text: `WebRTC ${family} STUN 回显 ${display(ip)}，${note}`, webrtc: family, note });
    }
  }
  return lines;
}

// The browser's own record of a request (Resource Timing), from its start to the last byte.
// Timing around the promise also counts the wait for a busy main thread before the
// callback runs, which on a slow phone adds up to ~100 ms while the page renders.
// `entries` are getEntriesByName(url, "resource"), sorted by start time. This request's own
// entry is the first one that starts with it: a later request to the same URL may finish first.
// null when there is none (not recorded, or the buffer was full).
export function networkDuration(entries, started) {
  for (const { startTime, responseEnd } of entries) {
    if (startTime < started - 1) continue;
    return startTime - started < 100 && responseEnd > startTime ? Math.round(responseEnd - startTime) : null;
  }
  return null;
}

// Dynamic imports cannot be aborted. Bound the wait; a retry requests a new URL (the browser
// caches a failed module) but keeps racing imports that only timed out, so on a slow but working
// link the download already in flight can still win. The first module to arrive is the only one used.
export function retryableModule(importModule, timeoutMs = 8000) {
  let current;
  let loaded;
  let attempts = 0;
  const inFlight = new Set();
  return () => {
    if (current) return current;
    // An import that timed out may finish later while nobody waits; use it rather than load again.
    if (loaded) return (current = loaded);
    const suffix = attempts ? "?retry=" + attempts : "";
    attempts += 1;
    const imported = Promise.resolve().then(() => importModule(suffix));
    inFlight.add(imported);
    imported.then(() => {
      loaded ??= imported;
      inFlight.clear();
    }, () => inFlight.delete(imported));
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("Module load timed out");
        error.name = "TimeoutError";
        reject(error);
      }, timeoutMs);
    });
    // Reject only when every candidate fails or this attempt times out.
    const ready = inFlight.size === 1 ? imported : Promise.any(inFlight);
    current = Promise.race([ready, deadline]).catch((error) => {
      current = undefined;
      throw error;
    }).finally(() => clearTimeout(timer));
    return current;
  };
}
