const probes = [
  {
    id: "domestic",
    providers: [
      {
        url: "https://uapis.cn/api/v1/network/myip",
        read: ({ ip, region, isp }) => ({ ip, details: [region, isp] }),
      },
      {
        url: "https://myip.ipip.net/json",
        read: ({ data }) => ({ ip: data?.ip, details: data?.location }),
      },
    ],
  },
  {
    id: "overseas",
    providers: [
      {
        url: "https://api64.ipify.org/?format=json",
        read: ({ ip }) => ({ ip }),
      },
    ],
  },
  {
    id: "proxy",
    providers: [
      {
        url: "https://ipinfo.io/json",
        read: ({ ip, city, region, country, org }) => ({
          ip,
          details: [country, region, city, org],
        }),
      },
    ],
  },
];

const timeoutMs = 4500;
const refresh = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const googleStatus = document.querySelector("#google-status");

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
      return { ip: new URL(`https://[${ip}]/`).hostname.slice(1, -1), family: "IPv6" };
    } catch {
      return null;
    }
  }
  return null;
}

async function fetchAddress(provider) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(provider.url, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { ip, details = [] } = provider.read(await response.json());
    const address = getAddress(ip);
    if (!address) throw new Error("无有效 IP");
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

async function testProbe({ id, providers }) {
  const card = document.getElementById(id);
  const status = card.querySelector("[data-status]");
  const source = card.querySelector("[data-source]");
  const readout = card.querySelector("[data-ip]");
  const details = card.querySelector("[data-details]");
  const copy = card.querySelector("[data-copy]");
  setStatus(status, "检测中");
  readout.textContent = "—";
  details.textContent = "等待端点回显";
  copy.disabled = true;
  copy.textContent = "复制";

  const failures = [];
  for (const provider of providers) {
    const host = new URL(provider.url).hostname;
    source.href = provider.url;
    source.textContent = host;

    try {
      const { ip, family, details: metadata } = await fetchAddress(provider);
      readout.textContent = ip;
      details.textContent = [family, ...metadata].join(" · ");
      setStatus(status, failures.length ? "备用端点成功" : "已取得 IP", "success");
      copy.disabled = false;
      return true;
    } catch (error) {
      failures.push(`${host}（${error.message}）`);
    }
  }

  setStatus(status, "检测失败", "error");
  details.textContent = failures.join("；");
  return false;
}

function testGoogle() {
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
    image.src = `https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png?ip0=${Date.now()}`;
  });
}

async function runChecks() {
  refresh.disabled = true;
  refresh.textContent = "检测中…";
  summary.textContent = "浏览器正在分别访问各探测端点…";
  try {
    const [results] = await Promise.all([Promise.all(probes.map(testProbe)), testGoogle()]);
    const received = results.filter(Boolean).length;
    summary.textContent = `${received} / ${probes.length} 个 IP 探测已取得结果`;
  } finally {
    refresh.disabled = false;
    refresh.textContent = "重新检测";
  }
}

for (const button of document.querySelectorAll("[data-copy]")) {
  const readout = button.closest(".card").querySelector("[data-ip]");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(readout.textContent);
      button.textContent = "已复制";
    } catch {
      button.textContent = "请手动复制";
    }
  });
}

refresh.addEventListener("click", runChecks);
void runChecks();
