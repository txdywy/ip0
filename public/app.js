const ipip = {
  url: "https://myip.ipip.net/json",
  read: ({ data }) => ({ ip: data?.ip, details: data?.location }),
};

const readIpinfo = ({ ip, city, region, country, org }) => ({
  ip,
  details: [country, region, city, org],
});
const readIp = ({ ip }) => ({ ip });

const probes = {
  domestic: {
    IPv4: [
      {
        url: "https://uapis.cn/api/v1/network/myip",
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
      { url: "https://api.ipify.org/?format=json", read: readIp },
      { url: "https://api-ipv4.ip.sb/jsonip", read: readIp },
    ],
    IPv6: [
      { url: "https://api6.ipify.org/?format=json", read: readIp },
      { url: "https://api-ipv6.ip.sb/jsonip", read: readIp },
    ],
  },
  proxy: {
    IPv4: [{ url: "https://ipinfo.io/json", read: readIpinfo }],
    IPv6: [{ url: "https://v6.ipinfo.io/json", read: readIpinfo }],
  },
};

const timeoutMs = 4500;
const refresh = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const rowTemplate = document.querySelector("#address-row");

function setStatus(element, text, state = "") {
  element.textContent = text;
  element.dataset.state = state;
}

function getAddress(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim();
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    const octets = ip.split(".");
    if (octets.every((octet) => Number(octet) <= 255 && String(Number(octet)) === octet)) {
      return { ip, family: "IPv4" };
    }
  }
  if (ip.includes(":") && /^[\da-f:.]+$/i.test(ip)) {
    try {
      const canonical = new URL(`https://[${ip}]/`).hostname.slice(1, -1);
      if (!canonical.startsWith("::ffff:")) return { ip: canonical, family: "IPv6" };
    } catch {
      return null;
    }
  }
  return null;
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
  try {
    const request = provider.request ?? requestJson;
    const { ip, details = [] } = provider.read(await request(provider.url, controller.signal));
    const address = getAddress(ip);
    if (!address) throw new Error("无有效 IP");
    if (address.family !== family) throw new Error(`返回 ${address.family}`);
    const metadata = Array.isArray(details)
      ? details.filter((part) => typeof part === "string" && part.trim()).map((part) => part.trim())
      : [];
    return { ...address, details: [...new Set(metadata)] };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("请求超时");
    if (error instanceof TypeError) throw new Error("网络或跨域请求失败");
    if (error instanceof SyntaxError) throw new Error("回显格式异常");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function testProbe({ row, family, providers }) {
  const status = row.querySelector("[data-status]");
  const source = row.querySelector("[data-source]");
  const readout = row.querySelector("[data-ip]");
  const details = row.querySelector("[data-details]");
  const copy = row.querySelector("[data-copy]");
  setStatus(status, "检测中");
  readout.textContent = "—";
  details.textContent = "等待端点回显";
  details.hidden = false;
  copy.disabled = true;
  copy.textContent = "复制";

  const failures = [];
  for (const provider of providers) {
    const host = new URL(provider.url).hostname;
    source.href = provider.url;
    source.textContent = host;

    try {
      const { ip, details: metadata } = await fetchAddress(provider, family);
      readout.textContent = ip;
      details.textContent = metadata.join(" · ");
      details.hidden = metadata.length === 0;
      setStatus(status, failures.length ? "备用端点成功" : "已取得 IP", "success");
      copy.disabled = false;
      return true;
    } catch (error) {
      failures.push(`${host}（${error.message}）`);
    }
  }

  setStatus(status, "未测到 IP", "error");
  details.textContent = failures.join("；");
  return false;
}

function testGoogle(family) {
  const googleStatus = document.getElementById(`google-${family}`);
  setStatus(googleStatus, "检测中");
  return new Promise((resolve) => {
    const image = new Image();
    const finish = (message, state) => {
      clearTimeout(timeout);
      image.onload = image.onerror = null;
      image.removeAttribute("src");
      setStatus(googleStatus, message, state);
      resolve();
    };
    const timeout = setTimeout(() => finish("请求超时", "error"), timeoutMs);
    image.onload = () => finish("资源加载成功", "success");
    image.onerror = () => finish("加载失败", "error");
    image.referrerPolicy = "no-referrer";
    image.src = `https://${family}.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png?ip0=${Date.now()}`;
  });
}

async function runChecks() {
  refresh.disabled = true;
  refresh.textContent = "检测中…";
  summary.textContent = "浏览器正在分别访问各探测端点…";
  try {
    const [results] = await Promise.all([
      Promise.all(addressRows.map(testProbe)),
      testGoogle("ipv4"),
      testGoogle("ipv6"),
    ]);
    const received = results.filter(Boolean).length;
    summary.textContent = `${received} / ${addressRows.length} 个 IP 探测已取得结果`;
  } finally {
    refresh.disabled = false;
    refresh.textContent = "重新检测";
  }
}

function addAddressRow(card, family, providers) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  row.querySelector("[data-family]").textContent = family;
  const button = row.querySelector("[data-copy]");
  button.setAttribute("aria-label", `复制${card.querySelector("h3").textContent} ${family}`);
  const readout = row.querySelector("[data-ip]");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(readout.textContent);
      button.textContent = "已复制";
    } catch {
      button.textContent = "请手动复制";
    }
  });
  card.querySelector("[data-addresses]").append(row);
  return { row, family, providers };
}

const addressRows = Object.entries(probes).flatMap(([id, families]) => {
  const card = document.getElementById(id);
  return Object.entries(families).map(([family, providers]) => addAddressRow(card, family, providers));
});

refresh.addEventListener("click", runChecks);
void runChecks();
