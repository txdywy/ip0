const ipip = {
  url: "https://myip.ipip.net/json",
  geo: true,
  read: ({ data }) => ({ ip: data?.ip, details: data?.location }),
};

const readIp = ({ ip }) => ({ ip });

// Google's authoritative DNS echoes the EDNS client subnet it received from
// Google Public DNS, i.e. the address Google saw for this browser, truncated.
const googleEcho = "/resolve?name=o-o.myaddr.l.google.com&type=TXT";
const readGoogle = ({ Answer }) => {
  const prefix = "edns0-client-subnet ";
  const record = Array.isArray(Answer)
    ? Answer.map(({ data }) => (typeof data === "string" ? data.replace(/"/g, "").trim() : ""))
        .find((data) => data.startsWith(prefix))
    : undefined;
  return { ip: record?.slice(prefix.length) };
};

// RFC 8484 GET form of the same TXT query, for hosts that only serve wire format.
const googleWireQuery = "AAABAAABAAAAAAAAA28tbwZteWFkZHIBbAZnb29nbGUDY29tAAAQAAE";
const readGoogleWire = (bytes) => {
  const text = new TextDecoder("latin1").decode(bytes);
  return { ip: text.match(/edns0-client-subnet ([\da-f:.]+\/\d+)/i)?.[1] };
};

const groups = {
  domestic: "国内",
  overseas: "海外",
  google: "Google",
};

const probes = {
  domestic: {
    IPv4: [
      {
        url: "https://uapis.cn/api/v1/network/myip",
        geo: true,
        read: ({ ip, region, isp }) => ({ ip, details: [region, isp] }),
      },
      ipip,
    ],
    IPv6: [
      {
        url: "https://ipv6.testipv6.cn/ip/",
        read: readIp,
        request: requestDomesticIPv6,
      },
      ipip,
    ],
  },
  overseas: {
    IPv4: [
      { url: "https://ipinfo.io/json", read: readIp },
      { url: "https://api.ipify.org/?format=json", read: readIp },
      { url: "https://api-ipv4.ip.sb/jsonip", read: readIp },
    ],
    IPv6: [
      { url: "https://v6.ipinfo.io/json", read: readIp },
      { url: "https://api6.ipify.org/?format=json", read: readIp },
      { url: "https://api-ipv6.ip.sb/jsonip", read: readIp },
    ],
  },
  google: {
    // dns.google is dual-stack; the IP literals pin IPv4 when the browser prefers IPv6.
    IPv4: [
      { url: `https://dns.google${googleEcho}`, read: readGoogle },
      { url: `https://8.8.8.8${googleEcho}`, read: readGoogle },
      { url: `https://8.8.4.4${googleEcho}`, read: readGoogle },
    ],
    // dns64.dns.google only has AAAA records, so it always measures the IPv6 path.
    IPv6: [
      { url: `https://dns64.dns.google${googleEcho}`, read: readGoogle },
      { url: `https://dns64.dns.google/dns-query?dns=${googleWireQuery}`, read: readGoogleWire, request: requestBytes },
    ],
  },
};

const timeoutMs = 4500;
const refresh = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const progress = document.querySelector("#progress");
const ipv6Count = document.querySelector("#ipv6-count");
const rowTemplate = document.querySelector("#address-row");

function setStatus(element, text, state = "") {
  element.textContent = text;
  element.dataset.state = state;
}

function parseIp(value) {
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
function getAddress(value) {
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

function toBigInt(ip, family) {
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

function contains(network, address) {
  if (network.family !== address.family || address.prefix !== undefined) return false;
  const bits = BigInt(network.family === "IPv4" ? 32 : 128);
  const shift = bits - BigInt(network.prefix);
  const base = network.ip.split("/")[0];
  return toBigInt(base, network.family) >> shift === toBigInt(address.ip, address.family) >> shift;
}

async function requestJson(url, signal) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function requestBytes(url, signal) {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function requestDomesticIPv6(url, signal) {
  // The provider returns JSONP. An opaque-origin iframe keeps it outside the app.
  const callback = 'function receiveProbe(data) { parent.postMessage({ type: "ip0-domestic-ipv6", ip: data.ip }, "*"); }';
  const callbackHash = "sha256-SojZTumT/U1fOPqGdV00gkCxAhdGA6mYeTJigKQspzM=";
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.title = "国内 IPv6 探测";
  iframe.sandbox = "allow-scripts";
  iframe.referrerPolicy = "no-referrer";
  iframe.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src '${callbackHash}' ${url}">
    <script>${callback}</script>
    <script src="${url}?callback=receiveProbe&amp;_=${Date.now()}"></script>`;

  return new Promise((resolve, reject) => {
    function cleanup() {
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      iframe.remove();
    }
    function onMessage(event) {
      if (event.source !== iframe.contentWindow || event.origin !== "null") return;
      if (event.data?.type !== "ip0-domestic-ipv6") return;
      cleanup();
      resolve({ ip: event.data.ip });
    }
    function onAbort() {
      cleanup();
      reject(signal.reason);
    }
    window.addEventListener("message", onMessage);
    signal.addEventListener("abort", onAbort, { once: true });
    document.body.append(iframe);
  });
}

async function fetchAddress(provider, family) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const request = provider.request ?? requestJson;
    const { ip, details = [] } = provider.read(await request(provider.url, controller.signal));
    const latency = Math.round(performance.now() - started);
    const address = getAddress(ip);
    if (!address) throw new Error("无有效 IP");
    if (address.family !== family) throw new Error(`连接走了 ${address.family}，未走 ${family}`);
    return { ...address, latency, details: cleanParts(details) };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("请求超时");
    if (error instanceof TypeError) throw new Error("网络或跨域请求失败");
    if (error instanceof SyntaxError) throw new Error("回显格式异常");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function cleanParts(parts) {
  const list = (Array.isArray(parts) ? parts : [parts])
    .filter((part) => typeof part === "string" && part.trim())
    .map((part) => part.trim());
  return [...new Set(list)];
}

// Free, keyless, CORS-enabled IP databases. Results are cached per address.
const geoProviders = [
  {
    host: "ipwho.is",
    url: (ip) => `https://ipwho.is/${encodeURIComponent(ip)}?lang=zh-CN&fields=success,message,country,country_code,region,city,connection`,
    read: ({ success, message, country, country_code, region, city, connection = {} }) => {
      if (success === false) throw new Error(message || "查询失败");
      return {
        code: country_code,
        place: [country, region, city],
        network: [connection.org || connection.isp, connection.asn ? `AS${connection.asn}` : ""],
      };
    },
  },
  {
    host: "ipapi.is",
    url: (ip) => `https://api.ipapi.is/?q=${encodeURIComponent(ip)}`,
    read: ({ error, country, region, city, company, asn }) => {
      if (error) throw new Error(error);
      const [number, ...name] = typeof asn === "string" ? asn.split(" ") : [];
      return {
        code: countryCode(country),
        place: [country, region, city],
        network: [company?.name ?? company ?? name.join(" "), number],
      };
    },
  },
];
const geoCache = new Map();

// Map country names in Chinese or English (e.g. "中国", "United States") to ISO codes.
let countryNames;
function countryCode(name) {
  if (typeof name !== "string" || !name.trim()) return "";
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
      countryNames.set("中国", "CN").set("美国", "US").set("香港", "HK").set("澳门", "MO").set("台湾", "TW");
      countryNames.set("Hong Kong", "HK").set("Macau", "MO").set("Macao", "MO").set("Korea", "KR").set("Republic of Korea", "KR");
    } catch {
      // Older browsers without Intl.DisplayNames simply get no flag.
    }
  }
  return countryNames.get(name.trim()) ?? "";
}

function flagEmoji(code) {
  if (typeof code !== "string" || !/^[a-z]{2}$/i.test(code)) return "";
  return String.fromCodePoint(...[...code.toUpperCase()].map((letter) => 0x1f1a5 + letter.charCodeAt(0)));
}

function formatPlace(parts) {
  // Skip a part that an earlier one already covers, e.g. "上海" after "上海市".
  return cleanParts(parts)
    .filter((part, index, list) => !list.slice(0, index).some((earlier) => earlier.startsWith(part)))
    .join(" ");
}

async function lookupGeo(ip) {
  if (!geoCache.has(ip)) {
    geoCache.set(ip, (async () => {
      for (const provider of geoProviders) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const { code, place, network } = provider.read(await requestJson(provider.url(ip), controller.signal));
          const text = [formatPlace(place), ...cleanParts(network)].filter(Boolean).join(" · ");
          if (text) return { text, host: provider.host, flag: flagEmoji(code) };
        } catch {
          // Try the next database.
        } finally {
          clearTimeout(timeout);
        }
      }
      geoCache.delete(ip);
      return null;
    })());
  }
  return geoCache.get(ip);
}

async function showGeo(probe) {
  const { row, result, geoFromProbe } = probe;
  const geo = row.querySelector("[data-geo]");
  const text = row.querySelector("[data-geo-text]");
  const source = row.querySelector("[data-geo-source]");
  const flag = row.querySelector("[data-flag]");
  geo.hidden = false;
  if (geoFromProbe && result.details.length) {
    // Domestic sources put the country first, e.g. "中国 上海" or ["中国", "上海", …].
    const country = result.details[0].split(/\s+/)[0];
    flag.textContent = flagEmoji(countryCode(country));
    text.textContent = result.details.join(" · ");
    source.textContent = geoFromProbe;
    return;
  }
  geo.dataset.loading = "";
  flag.textContent = "";
  text.textContent = "正在查询归属地";
  source.textContent = "";
  const info = await lookupGeo(result.ip.split("/")[0]);
  if (probe.result !== result) return;
  delete geo.dataset.loading;
  flag.textContent = info?.flag ?? "";
  text.textContent = info ? `${result.prefix === undefined ? "" : "网段 "}${info.text}` : "归属地查询失败";
  source.textContent = info?.host ?? "";
}

function showNotes(probe) {
  const details = probe.row.querySelector("[data-details]");
  details.textContent = probe.notes.join(" · ");
  details.hidden = probe.notes.length === 0;
}

function setLatency(element, ms) {
  element.hidden = ms === undefined;
  if (ms === undefined) return;
  element.textContent = `${ms} ms`;
  element.dataset.speed = ms < 300 ? "fast" : ms < 1000 ? "medium" : "slow";
}

let finished = 0;
function markFinished() {
  finished += 1;
  progress.style.setProperty("--done", finished / addressRows.length);
  summary.textContent = `正在检测 · 已完成 ${finished} / ${addressRows.length}`;
}

async function testProbe(probe) {
  const { row, family, providers } = probe;
  const card = row.closest(".card");
  const status = row.querySelector("[data-status]");
  const latency = row.querySelector("[data-latency]");
  const source = row.querySelector("[data-source]");
  const readout = row.querySelector("[data-ip]");
  const geo = row.querySelector("[data-geo]");
  const copy = row.querySelector("[data-copy]");
  probe.result = null;
  probe.notes = [];
  showNotes(probe);
  row.dataset.state = "loading";
  card.dataset.busy = "";
  readout.textContent = "";
  geo.hidden = true;
  copy.disabled = true;
  copy.textContent = "复制";
  setLatency(latency);

  const started = performance.now();
  let attempt = "";
  const tick = () => {
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    setStatus(status, `${attempt}检测中 ${seconds} s`, "loading");
  };
  tick();
  const ticker = setInterval(tick, 100);

  const failures = [];
  try {
    for (const [index, provider] of providers.entries()) {
      const host = new URL(provider.url).hostname;
      source.href = provider.url;
      source.textContent = host;
      attempt = index ? `备用 ${index}/${providers.length - 1} · ` : "";
      tick();

      try {
        probe.result = await fetchAddress(provider, family);
        probe.geoFromProbe = provider.geo ? host : "";
        clearInterval(ticker);
        row.dataset.state = "success";
        row.dataset.fresh = "";
        setTimeout(() => delete row.dataset.fresh, 400);
        readout.textContent = probe.result.ip;
        setLatency(latency, probe.result.latency);
        const kind = probe.result.prefix === undefined ? " IP" : "网段";
        setStatus(status, failures.length ? `备用端点取得${kind}` : `已取得${kind}`, "success");
        copy.disabled = false;
        void showGeo(probe);
        return true;
      } catch (error) {
        failures.push(`${host}（${error.message}）`);
      }
    }
    clearInterval(ticker);
    row.dataset.state = "error";
    readout.textContent = "—";
    setStatus(status, "未测到 IP", "error");
    probe.notes = failures;
    showNotes(probe);
    return false;
  } finally {
    clearInterval(ticker);
    if (!card.querySelector('[data-state="loading"]')) delete card.dataset.busy;
    markFinished();
  }
}

// Google only reveals a subnet, so say which full address from the other columns it covers.
function compareGoogle(probes) {
  for (const google of probes.filter((probe) => probe.group === "google" && probe.result)) {
    const peers = probes.filter((probe) => probe.group !== "google" && probe.family === google.family && probe.result);
    const matches = peers.filter((peer) => contains(google.result, peer.result));
    if (matches.length) {
      google.notes = matches.map((peer) => `${groups[peer.group]}出口落在此网段`);
    } else if (peers.length) {
      google.notes = [`${peers.map((peer) => groups[peer.group]).join("、")}出口均不在此网段`];
    }
    showNotes(google);
  }
}

async function runChecks() {
  refresh.disabled = true;
  refresh.textContent = "检测中…";
  finished = 0;
  progress.style.setProperty("--done", 0);
  progress.dataset.state = "running";
  summary.textContent = `正在检测 · 已完成 0 / ${addressRows.length}`;
  setStatus(ipv6Count, "检测中", "loading");
  const started = performance.now();
  try {
    const results = await Promise.all(addressRows.map(testProbe));
    compareGoogle(addressRows);
    const count = (family) => {
      const rows = addressRows.filter((probe) => probe.family === family);
      return `${rows.filter((probe) => probe.result).length} / ${rows.length}`;
    };
    const total = ((performance.now() - started) / 1000).toFixed(1);
    summary.textContent = `检测完成，用时 ${total} s · IPv4 已取得 ${count("IPv4")} · IPv6 已取得 ${count("IPv6")}（展开下方查看）`;
    const ipv6Received = addressRows.some((probe) => probe.family === "IPv6" && probe.result);
    setStatus(ipv6Count, `${count("IPv6")} 已取得`, ipv6Received ? "success" : "error");
    return results;
  } finally {
    progress.dataset.state = "done";
    refresh.disabled = false;
    refresh.textContent = "重新检测";
  }
}

function addAddressRow(group, family, providers) {
  const card = document.getElementById(family === "IPv4" ? group : `${group}-v6`);
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector("[data-family]").textContent = family;
  const button = row.querySelector("[data-copy]");
  button.setAttribute("aria-label", `复制${groups[group]} ${family}`);
  const readout = row.querySelector("[data-ip]");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(readout.textContent);
      button.textContent = "已复制";
    } catch {
      button.textContent = "请手动复制";
    }
  });
  card.querySelector("[data-slot]").append(row);
  return { row, group, family, providers };
}

const addressRows = Object.entries(probes).flatMap(([group, families]) =>
  Object.entries(families).map(([family, providers]) => addAddressRow(group, family, providers)),
);

refresh.addEventListener("click", runChecks);
void runChecks();
