import { extraGroups, geoProviders, groups, probes } from "./endpoints.js?v=39f2550a14";
import { cleanParts, contains, countryCode, flagEmoji, formatPlace, getAddress, reservedLabel, speedOf } from "./lib.js?v=42529daf63";

const timeoutMs = 10000;
// Extra time a probe frame may take to load before its own fetch timer starts.
const frameLoadMs = 5000;
// Start the next endpoint when the current one has not answered by then.
const hedgeMs = 2500;

const refresh = document.querySelector("#refresh");
const summary = document.querySelector("#summary");
const summaryProgress = document.querySelector("#summary-progress");
const progress = document.querySelector("#progress");
const ipv6Count = document.querySelector("#ipv6-count");
const extraCount = document.querySelector("#extra-count");
const rowTemplate = document.querySelector("#address-row");

function setStatus(element, text, state = "") {
  element.textContent = text;
  element.dataset.state = state;
}

const fetchOptions = {
  cache: "no-store",
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
};

const requesters = {
  async json(url, signal) {
    const response = await fetch(url, { ...fetchOptions, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  },
  async text(url, signal) {
    const response = await fetch(url, { ...fetchOptions, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  },
  async bytes(url, signal) {
    const response = await fetch(url, { ...fetchOptions, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  },
  // IP-literal trace pages run in public/probe/, whose own CSP can name IPv6 literals.
  frame(url, signal) {
    const iframe = document.createElement("iframe");
    iframe.hidden = true;
    iframe.title = "Cloudflare 探测";
    iframe.sandbox = "allow-scripts";
    iframe.referrerPolicy = "no-referrer";
    iframe.src = "./probe/";
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const errors = { timeout: "请求超时", network: "网络或跨域请求失败", blocked: "地址不在允许列表" };
    const describe = ({ error, ms }) => `${errors[error] ?? error}${Number.isFinite(ms) ? `（${(ms / 1000).toFixed(1)} s）` : ""}`;
    let settleReused;
    const reused = new Promise((resolve) => (settleReused = resolve));
    const lingering = setTimeout(() => cleanup(), timeoutMs * 2 + frameLoadMs);

    function cleanup() {
      clearTimeout(lingering);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      iframe.remove();
      settleReused(null);
    }
    let resolveFirst;
    let rejectFirst;
    function onMessage(event) {
      if (event.source !== iframe.contentWindow || event.origin !== "null") return;
      const data = event.data;
      if (data?.type === "ip0-probe-ready") {
        iframe.contentWindow.postMessage({ type: "ip0-probe", id, url, timeout: timeoutMs }, "*");
        return;
      }
      if (data?.type !== "ip0-probe-result" || data.id !== id) return;
      if (data.error) {
        cleanup();
        rejectFirst(new Error(describe(data)));
      } else if (data.phase === "first") {
        resolveFirst({ timed: true, data: data.body, ms: data.ms, reused });
      } else if (data.phase === "reused") {
        settleReused(Number.isFinite(data.ms) ? data.ms : null);
        cleanup();
      }
    }
    function onAbort() {
      cleanup();
      rejectFirst(signal.reason);
    }
    return new Promise((resolve, reject) => {
      resolveFirst = resolve;
      rejectFirst = reject;
      window.addEventListener("message", onMessage);
      signal.addEventListener("abort", onAbort, { once: true });
      document.body.append(iframe);
    });
  },
  jsonp(url, signal) {
    // The provider returns JSONP. An opaque-origin iframe keeps it outside the app.
    // The error listener reports a failed script load at once instead of waiting for the timeout.
    const callback = 'function receiveProbe(data) { parent.postMessage({ type: "ip0-domestic-ipv6", ip: data.ip }, "*"); } addEventListener("error", function (event) { if (event.target instanceof HTMLScriptElement) parent.postMessage({ type: "ip0-domestic-ipv6", failed: true }, "*"); }, true);';
    const callbackHash = "sha256-V79b5CLenettIUM8SDpS8EBzN3ffZwOVe74jU6Rsb7Y=";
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
        // A TypeError lets request() report it as a network failure with its elapsed time.
        if (event.data.failed) reject(new TypeError("script load failed"));
        else resolve({ ip: event.data.ip });
      }
      function onAbort() {
        cleanup();
        reject(signal.reason);
      }
      window.addEventListener("message", onMessage);
      signal.addEventListener("abort", onAbort, { once: true });
      document.body.append(iframe);
    });
  },
};

const hostOf = (provider) => new URL(provider.url).hostname;

// One request with its own timeout. `signal` cancels it early when another endpoint won.
async function request(provider, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  // A probe frame times its own fetch, so give it room to load first.
  const timeout = setTimeout(cancel, provider.request === "frame" ? timeoutMs + frameLoadMs : timeoutMs);
  const started = performance.now();
  try {
    const data = await requesters[provider.request ?? "json"](provider.url, controller.signal);
    // The probe frame times the fetch itself, which leaves out the frame's own load time.
    if (data?.timed) return { data: data.data, ms: data.ms, reused: data.reused };
    return { data, ms: Math.round(performance.now() - started) };
  } catch (error) {
    if (signal?.aborted) throw new Error("已取消");
    if (controller.signal.aborted) throw new Error("请求超时");
    // Elapsed time tells a quick refusal or reset apart from a connection that hangs.
    if (error instanceof TypeError) throw new Error(`网络或跨域请求失败（${((performance.now() - started) / 1000).toFixed(1)} s）`);
    if (error instanceof SyntaxError) throw new Error("回显格式异常");
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}

async function fetchAddress(provider, signal) {
  const { data, ms, reused } = await request(provider, signal);
  const { ip, details, extra } = provider.read(data);
  const address = getAddress(ip);
  if (!address) throw new Error("无有效 IP");
  return { ...address, latency: ms, reused, details: cleanParts(details), extra: cleanParts(extra) };
}

// Dual-stack answers are shared by both rows of a column within one run.
let shared = new Map();
const resetShared = () => (shared = new Map());
function fetchShared(provider) {
  if (!shared.has(provider.url)) shared.set(provider.url, fetchAddress(provider));
  return shared.get(provider.url);
}

function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("已取消"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function attempt(provider, family, signal) {
  const result = provider.stack === "dual"
    ? await untilAborted(fetchShared(provider), signal)
    : await fetchAddress(provider, signal);
  if (result.family !== family) {
    throw new Error(`连接走了 ${result.family}`);
  }
  return result;
}

// Try endpoints in order. A failure starts the next one at once; a slow endpoint
// gets company after hedgeMs, except endpoints marked lastResort, which only start
// once everything before them has failed. The first success wins and cancels the rest.
function race(probe, onAttempt) {
  const { providers, family } = probe;
  const controller = new AbortController();
  const failures = new Map();
  let next = 0;
  let pending = 0;
  let settled = false;
  let hedge;

  return new Promise((resolve) => {
    const finish = (outcome) => {
      settled = true;
      clearTimeout(hedge);
      controller.abort();
      resolve({ ...outcome, failures });
    };
    const launch = (hedged = false) => {
      clearTimeout(hedge);
      if (settled) return;
      // A last-resort endpoint waits until every earlier attempt has failed.
      if (providers[next]?.lastResort && (hedged || pending > 0)) return;
      if (next >= providers.length) {
        if (pending === 0) finish({});
        return;
      }
      const index = next++;
      const provider = providers[index];
      pending += 1;
      onAttempt(index, provider);
      attempt(provider, family, controller.signal).then(
        (result) => {
          if (!settled) finish({ result, provider, index });
        },
        (error) => {
          pending -= 1;
          if (settled) return;
          failures.set(index, error.message);
          launch();
        },
      );
      hedge = setTimeout(() => launch(true), hedgeMs);
    };
    launch();
  });
}

// Time a second request on the now-open connection, which is close to one round trip.
async function measureReused(provider) {
  try {
    return (await request(provider)).ms;
  } catch {
    return null;
  }
}

// Lookups are kept for a day in localStorage, which saves the free databases'
// quotas and makes repeat visits faster. Storage may be unavailable; that is fine.
const geoTtlMs = 24 * 60 * 60 * 1000;
const geoKey = (ip) => `ip0:geo:${ip}`;
function readStoredGeo(ip) {
  try {
    const stored = JSON.parse(localStorage.getItem(geoKey(ip)));
    if (stored && Date.now() - stored.at < geoTtlMs && typeof stored.text === "string") return stored;
  } catch {
    // Ignore unreadable entries.
  }
  return null;
}
function storeGeo(ip, info) {
  try {
    localStorage.setItem(geoKey(ip), JSON.stringify({ ...info, at: Date.now() }));
  } catch {
    // Private mode or a full quota.
  }
}

const geoCache = new Map();
function lookupGeo(ip) {
  if (!geoCache.has(ip)) {
    geoCache.set(ip, (async () => {
      const stored = readStoredGeo(ip);
      if (stored) return { text: stored.text, host: stored.host, flag: stored.flag ?? "" };
      for (const provider of geoProviders) {
        try {
          const { data } = await request({ url: provider.url(ip) });
          const { code, place, network } = provider.read(data);
          const text = [formatPlace(place), ...cleanParts(network)].filter(Boolean).join(" · ");
          if (text) {
            const info = { text, host: provider.host, flag: flagEmoji(code) };
            storeGeo(ip, info);
            return info;
          }
        } catch {
          // Try the next database.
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
  // Private and special-purpose ranges have no meaningful location to look up.
  const reserved = reservedLabel(result);
  if (reserved) {
    flag.textContent = "";
    text.textContent = reserved;
    source.textContent = "";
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
  const notes = [...(probe.result?.extra ?? []), ...probe.notes, ...probe.compareNotes];
  details.textContent = notes.join("；");
  details.hidden = notes.length === 0;
}

function setLatency(element, first, reused) {
  element.hidden = first === undefined;
  if (first === undefined) return;
  const value = element.querySelector("[data-latency-value]");
  const extra = element.querySelector("[data-latency-first]");
  if (reused === undefined) {
    value.textContent = `首连 ${first} ms`;
    extra.textContent = "";
    element.dataset.speed = "pending";
    element.title = "首次连接耗时，含 DNS 解析、握手和代理转发；正在测量复用连接的延迟";
  } else if (reused === null) {
    value.textContent = `首连 ${first} ms`;
    extra.textContent = "";
    element.dataset.speed = speedOf(first, false);
    element.title = "首次连接耗时，含 DNS 解析、握手和代理转发；复用连接测量失败";
  } else {
    value.textContent = `${reused} ms`;
    extra.textContent = `首连 ${first}`;
    element.dataset.speed = speedOf(reused);
    element.title = `复用连接的请求耗时，接近一次往返；首次连接 ${first} ms，含 DNS 解析、握手和代理转发`;
  }
}

let finished = 0;
function markFinished() {
  finished += 1;
  progress.style.setProperty("--done", finished / addressRows.length);
  summaryProgress.textContent = `正在检测 · 已完成 ${finished} / ${addressRows.length}`;
}

function fallbackNotes(outcome, providers) {
  const notes = [];
  for (let index = 0; index < outcome.index; index += 1) {
    const reason = outcome.failures.get(index) ?? `${hedgeMs / 1000} s 内未响应`;
    notes.push(`${hostOf(providers[index])}：${reason}`);
  }
  if (notes.length) notes.push(`已改用 ${hostOf(outcome.provider)}`);
  // Only worth saying when a domain-based primary fell back to an IP literal.
  if (outcome.provider.literal && !providers[0].literal) notes.push("经 IP 地址访问，不受按域名分流的规则影响");
  if (!outcome.provider.literal && providers[0].literal) notes.push("IP 直连失败，改经域名访问，可能命中不同的分流规则");
  return notes;
}

async function testProbe(probe, onDone = markFinished) {
  const { row, group, providers } = probe;
  const card = row.closest(".card");
  const status = row.querySelector("[data-status]");
  const latency = row.querySelector("[data-latency]");
  const source = row.querySelector("[data-source]");
  const readout = row.querySelector("[data-ip]");
  const geo = row.querySelector("[data-geo]");
  const copy = row.querySelector("[data-copy]");
  probe.result = null;
  probe.notes = [];
  probe.compareNotes = [];
  showNotes(probe);
  row.dataset.state = "loading";
  card.dataset.busy = "";
  readout.textContent = "";
  geo.hidden = true;
  copy.disabled = true;
  copy.textContent = "复制";
  setLatency(latency);

  const started = performance.now();
  let label = "";
  const tick = () => {
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    setStatus(status, `${label}检测中 ${seconds} s`, "loading");
  };
  const ticker = setInterval(tick, 100);

  try {
    const outcome = await race(probe, (index, provider) => {
      source.href = provider.url;
      source.textContent = hostOf(provider);
      label = index ? `备用 ${index}/${providers.length - 1} · ` : "";
      tick();
    });
    clearInterval(ticker);
    const kind = group === "google" ? "网段" : " IP";

    if (!outcome.result) {
      row.dataset.state = "error";
      readout.textContent = "—";
      setStatus(status, `未测到${kind}`, "error");
      probe.notes = providers.map((provider, index) => `${hostOf(provider)}（${outcome.failures.get(index) ?? "未响应"}）`);
      showNotes(probe);
      return false;
    }

    const { result, provider, index } = outcome;
    probe.result = result;
    probe.geoFromProbe = provider.geo ? hostOf(provider) : "";
    source.href = provider.url;
    source.textContent = hostOf(provider);
    row.dataset.state = "success";
    row.dataset.fresh = "";
    setTimeout(() => delete row.dataset.fresh, 400);
    readout.textContent = result.ip;
    setStatus(status, index ? `备用端点取得${kind}` : `已取得${kind}`, "success");
    copy.disabled = false;
    probe.notes = fallbackNotes(outcome, providers);
    showNotes(probe);
    setLatency(latency, result.latency);
    void showGeo(probe);
    // The probe frame times its own second request; JSONP loads a fresh iframe each
    // time, so a second request there would not reuse anything.
    const reused = result.reused ?? (provider.request === "jsonp" || provider.quota ? Promise.resolve(null) : measureReused(provider));
    void reused.then((ms) => {
      if (probe.result === result) setLatency(latency, result.latency, ms);
    });
    return true;
  } finally {
    clearInterval(ticker);
    if (!card.querySelector('[data-state="loading"]')) delete card.dataset.busy;
    onDone();
  }
}

// Google only reveals a subnet, so say which full address from the other columns it covers.
function compareGoogle(probes) {
  for (const google of probes.filter((probe) => probe.group === "google" && probe.result)) {
    const peers = probes.filter((probe) => ["domestic", "overseas"].includes(probe.group) && probe.family === google.family && probe.result);
    const matches = peers.filter((peer) => contains(google.result, peer.result));
    if (matches.length) {
      google.compareNotes = matches.map((peer) => `${groups[peer.group]}出口落在此网段`);
    } else if (peers.length) {
      google.compareNotes = [`${peers.map((peer) => groups[peer.group]).join("、")}出口均不在此网段`];
    }
    showNotes(google);
  }
}

function tally(rows) {
  const received = rows.filter((probe) => probe.result).length;
  return { text: `${received} / ${rows.length}`, state: received ? "success" : "error" };
}

// Refresh the summary line and the folded panels' counters from the current rows.
function updateSummary(prefix) {
  const main = addressRows.filter((probe) => !extraGroups.includes(probe.group));
  const ipv4 = tally(main.filter((probe) => probe.family === "IPv4"));
  const ipv6 = tally(main.filter((probe) => probe.family === "IPv6"));
  const extra = tally(addressRows.filter((probe) => extraGroups.includes(probe.group)));
  summary.textContent = `${prefix} · IPv4 已取得 ${ipv4.text} · IPv6 已取得 ${ipv6.text} · 更多检测已取得 ${extra.text}`;
  setStatus(ipv6Count, `${ipv6.text} 已取得`, ipv6.state);
  setStatus(extraCount, `${extra.text} 已取得`, extra.state);
}

let running = false;
const retryButtons = [];
function setRunning(value) {
  running = value;
  refresh.disabled = value || retryButtons.some((button) => button.dataset.spinning !== undefined);
  for (const button of retryButtons) button.disabled = value || button.dataset.spinning !== undefined;
}

async function runChecks() {
  setRunning(true);
  refresh.textContent = "检测中…";
  resetShared();
  finished = 0;
  progress.style.setProperty("--done", 0);
  progress.dataset.state = "running";
  summary.textContent = "";
  summaryProgress.textContent = `正在检测 · 已完成 0 / ${addressRows.length}`;
  setStatus(ipv6Count, "检测中", "loading");
  setStatus(extraCount, "检测中", "loading");
  const started = performance.now();
  try {
    await Promise.all(addressRows.map((probe) => testProbe(probe)));
    compareGoogle(addressRows);
    summaryProgress.textContent = "";
    updateSummary(`检测完成，用时 ${((performance.now() - started) / 1000).toFixed(1)} s`);
    // analytics.js waits for this so the tag does not compete with the measurements.
    document.dispatchEvent(new Event("ip0:checks-done"));
  } finally {
    progress.dataset.state = "done";
    refresh.textContent = "重新检测";
    setRunning(false);
  }
}

// Re-run only the rows inside one card.
async function retryCard(card, button) {
  const rows = addressRows.filter((probe) => card.contains(probe.row));
  button.dataset.spinning = "";
  setRunning(running);
  resetShared();
  const started = performance.now();
  try {
    await Promise.all(rows.map((probe) => testProbe(probe, () => {})));
    compareGoogle(addressRows);
    const title = card.querySelector("h3").textContent;
    updateSummary(`已重新检测“${title}”，用时 ${((performance.now() - started) / 1000).toFixed(1)} s`);
  } finally {
    delete button.dataset.spinning;
    setRunning(running);
  }
}

const retryIcon = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M13.6 2.4v3.1h-3.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function addRetryButton(card) {
  if (card.querySelector(".retry")) return;
  const heading = card.querySelector("h3");
  const head = document.createElement("div");
  head.className = "card-head";
  heading.replaceWith(head);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "retry";
  button.title = "重新检测此项";
  button.setAttribute("aria-label", `重新检测${heading.textContent}${card.closest("#ipv6-panel") ? " IPv6" : ""}`);
  button.innerHTML = retryIcon;
  button.addEventListener("click", () => retryCard(card, button));
  head.append(heading, button);
  retryButtons.push(button);
}

function addAddressRow(group, family, providers) {
  const card = document.getElementById(extraGroups.includes(group) || family === "IPv4" ? group : `${group}-v6`);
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
  addRetryButton(card);
  return { row, group, family, providers };
}

const addressRows = Object.entries(probes).flatMap(([group, families]) =>
  Object.entries(families).map(([family, providers]) => addAddressRow(group, family, providers)),
);

refresh.addEventListener("click", runChecks);
void runChecks();
