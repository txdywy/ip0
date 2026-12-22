import { dnsExit, extraGroups, geoProviders, groups, probes } from "./endpoints.016e97dc51.js";
import { cleanParts, contains, countryOfDetails, echoAddress, flagEmoji, formatPlace, groupResolvers, isDnsMessage, networkDuration, reservedLabel, retryableModule, speedOf } from "./lib.7a0e5ef708.js";
import { createProbeRunner, createStunPool, findResolvers } from "./probe-runner.d62b226268.js";
import { hostOf, noDns, notesFor, reportText, sampleDescriptions, verdictFor } from "./report.0b2803e502.js";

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
const verdictList = document.querySelector("#verdict-lines");
const routeSummary = document.querySelector("#route-summary");
const routingText = { pending: "正在检测", unknown: "暂无法判断", same: "出口一致", different: "出口不同", changed: "复测有变化" };
const glance = document.querySelector("#glance");
const copyAll = document.querySelector("#copy-all");
const copySafe = document.querySelector("#copy-safe");
const copyReport = document.querySelector("#copy-report");
const copyFeedback = document.querySelector("#copy-feedback");
const enableWebrtc = document.querySelector("#enable-webrtc");
const runDns = document.querySelector("#run-dns");
const dnsList = document.querySelector("#dns-list");
const dnsStatus = document.querySelector("#dns-status");
const siteRefresh = document.querySelector("#site-refresh");
const siteRefreshStatus = document.querySelector("#site-refresh-status");

function setStatus(element, text, state = "") {
  element.textContent = text;
  element.dataset.state = state;
}

// Latency comes from the browser's Resource Timing record when it has one (see networkDuration).
// A run adds about 40 entries; the default buffer of 250 would fill after a few refreshes. When
// even this one is full, clearing it makes room, and the waiting entries are added afterwards.
performance.setResourceTimingBufferSize?.(1000);
performance.addEventListener?.("resourcetimingbufferfull", () => performance.clearResourceTimings());
function elapsedSince(url, started) {
  const entries = performance.getEntriesByName?.(url, "resource") ?? [];
  return networkDuration(entries, started) ?? Math.round(performance.now() - started);
}

const fetchOptions = {
  cache: "no-store",
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
};

// public/probe/ fetches IP-literal URLs and runs JSONP echoes in an opaque-origin sandbox, so
// the main page's CSP never trusts a third-party script. The sandbox owns the network timing
// and takes another sample only when this endpoint wins.
async function requestFrame(url, signal) {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.title = "IP 探测";
  iframe.sandbox = "allow-scripts";
  iframe.referrerPolicy = "no-referrer";
  iframe.src = "./probe/";
  const errors = { timeout: "请求超时", network: "网络或跨域请求失败", blocked: "地址不在允许列表", format: "回显格式异常" };

  function sampleFrame(signal, initial) {
    return new Promise((resolve, reject) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let timer;
      let sent = false;

      function finish(error, value) {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(value);
      }
      function onAbort() {
        // AbortSignal.reason needs Chrome 98 or Safari 15.4; without an error this would resolve.
        finish(signal.reason ?? new Error("已取消"));
      }
      function sendProbe() {
        if (sent) return;
        sent = true;
        clearTimeout(timer);
        // Give the child time to report its own timeout and measured duration.
        timer = setTimeout(() => finish(new Error("请求超时")), timeoutMs + 250);
        iframe.contentWindow.postMessage({ type: "ip0-probe", id, url, timeout: timeoutMs, single: true }, "*");
      }
      function onMessage(event) {
        if (event.source !== iframe.contentWindow || event.origin !== "null") return;
        const data = event.data;
        if (initial && data?.type === "ip0-probe-ready") sendProbe();
        if (!sent || data?.type !== "ip0-probe-result" || data.id !== id || data.phase === "reused") return;
        if (data.error) {
          const elapsed = Number.isFinite(data.ms) ? `（${(data.ms / 1000).toFixed(1)} s）` : "";
          finish(new Error(`${errors[data.error] ?? data.error}${elapsed}`));
        } else {
          finish(null, { data: data.body, ms: data.ms });
        }
      }

      if (signal?.aborted) return onAbort();
      window.addEventListener("message", onMessage);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (initial) {
        timer = setTimeout(() => finish(new Error("探测页面加载超时")), frameLoadMs);
        document.body.append(iframe);
      } else {
        sendProbe();
      }
    });
  }

  const dispose = () => iframe.remove();
  try {
    const first = await sampleFrame(signal, true);
    return {
      ...first,
      dispose,
      async repeat(signal) {
        try {
          return await sampleFrame(signal, false);
        } finally {
          dispose();
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

// STUN normally answers within a second; a blocked UDP path would otherwise hold
// the row until ICE gathering gives up.
const stunTimeoutMs = 5000;

// Gather server-reflexive candidates: the public address a STUN server saw over UDP.
function requestStun(url, signal, accept) {
  return new Promise((resolve, reject) => {
    let connection;
    try {
      connection = new RTCPeerConnection({ iceServers: [{ urls: url }] });
    } catch {
      reject(new Error("浏览器不支持或禁用了 WebRTC"));
      return;
    }
    let done = false;
    let timer;
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      connection.close();
      if (error) reject(error);
      else resolve();
    }
    function onAbort() {
      finish(signal.reason ?? new Error("已取消"));
    }
    connection.addEventListener("icecandidate", ({ candidate }) => {
      if (!candidate) return finish();
      // RTCIceCandidate.type and .address arrived in Firefox 126 and Safari 14.1; older browsers
      // only give the SDP line "candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> …".
      const fields = String(candidate.candidate ?? "").split(" ");
      const type = candidate.type ?? fields[fields.indexOf("typ") + 1];
      const address = candidate.address ?? fields[4];
      if (type === "srflx" && address) {
        const candidateIP = echoAddress({}, address);
        if (candidateIP) accept(candidateIP.family, candidateIP.ip);
      }
    });
    connection.addEventListener("icegatheringstatechange", () => {
      if (connection.iceGatheringState === "complete") finish();
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish(), stunTimeoutMs);
    void (async () => {
      try {
        connection.createDataChannel("ip0");
        await connection.setLocalDescription(await connection.createOffer());
      } catch {
        finish(new Error("WebRTC 无法建立连接"));
      }
    })();
  });
}

const requesters = {
  async json(url, signal) {
    const response = await fetch(url, { ...fetchOptions, signal });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.retryAfter = response.headers.get("retry-after");
      throw error;
    }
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
    if (!isDnsMessage(response)) throw new Error("DNS 响应类型异常");
    return new Uint8Array(await response.arrayBuffer());
  },
};

// STUN URLs cannot be opened in a tab, so they are shown without a link.
function setSource(source, provider) {
  const label = hostOf(provider);
  if (!/^https?:/.test(provider.url)) {
    source.textContent = label;
    return;
  }
  const link = source.firstElementChild ?? document.createElement("a");
  link.href = provider.url;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = label;
  if (!link.parentNode) source.replaceChildren(link);
}

// One request with its own timeout. `signal` cancels it early when another endpoint won.
// The inline script in index.html sends the first request of each row as soon as the
// HTML arrives (window.ip0Early: url → { started, promise }). The first run takes those
// answers instead of waiting for this module to load; later runs fetch afresh.
const early = window.ip0Early instanceof Map ? window.ip0Early : new Map();
function takeEarly(provider) {
  if (!["json", "text", undefined].includes(provider.request)) return null;
  const entry = early.get(provider.url);
  early.delete(provider.url);
  return entry ?? null;
}

async function useEarly(provider, { promise, abort }, signal) {
  const onAbort = () => abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    const outcome = await promise;
    if (signal?.aborted || outcome.error === "cancelled") throw new Error("已取消");
    if (outcome.error === "timeout") throw new Error("请求超时");
    if (outcome.error) throw new Error(`网络或跨域请求失败（${(outcome.ms / 1000).toFixed(1)} s）`);
    if (!outcome.ok) throw new Error(`HTTP ${outcome.status}`);
    let data;
    try {
      data = provider.request === "text" ? outcome.body : JSON.parse(outcome.body);
    } catch {
      throw new Error("回显格式异常");
    }
    return { data, ms: outcome.ms };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

async function request(provider, signal) {
  if (signal?.aborted) throw signal.reason;
  const prefetched = takeEarly(provider);
  if (prefetched) return useEarly(provider, prefetched, signal);
  if (provider.request === "frame" || provider.request === "jsonp") return requestFrame(provider.url, signal);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, timeoutMs);
  const started = performance.now();
  try {
    const data = await requesters[provider.request ?? "json"](provider.url, controller.signal);
    return { data, ms: elapsedSince(provider.url, started) };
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

function readAddress(provider, data) {
  const { ip, details, extra } = provider.read(data);
  const address = echoAddress(provider, ip);
  if (!address) throw new Error("无有效 IP");
  return { ...address, details: cleanParts(details), extra: cleanParts(extra) };
}

async function fetchAddress(provider, signal, stun) {
  const { data, ms, repeat, dispose } = await (provider.request === "stun"
    ? stun(provider, signal) : request(provider, signal));
  try {
    return { ...readAddress(provider, data), latency: ms, repeat, dispose };
  } catch (error) {
    dispose?.();
    throw error;
  }
}

async function measureAgain(provider, result, signal) {
  if (provider.request === "stun" || provider.quota) {
    result.dispose?.();
    return { state: "skipped" };
  }
  try {
    const { data, ms } = await (result.repeat ? result.repeat(signal) : request(provider, signal));
    const next = readAddress(provider, data);
    if (next.ip !== result.ip || next.family !== result.family) return { state: "changed" };
    return { state: "matched", ms };
  } catch {
    return { state: "failed" };
  }
}

// Keep lookups in this page's memory and remove keys written by older releases.
const geoTtlMs = 24 * 60 * 60 * 1000;
const geoCacheLimit = 64;
const geoCache = new Map();
const pendingGeo = new Map();
const geoCooldown = new Map();
const geoQueue = [];
let geoRequests = 0;
const maxGeoRequests = 3;

// Queued lookups recheck the cooldown before making a request. Only provider
// deadlines survive a reload in this tab, never addresses or responses.
function cooldownFor(host) {
  if (!geoCooldown.has(host)) {
    let until = 0;
    try { until = Number(sessionStorage.getItem("ip0:retry:" + host)) || 0; } catch {}
    geoCooldown.set(host, until);
  }
  return geoCooldown.get(host);
}

async function queuedGeo(ip) {
  if (geoRequests >= maxGeoRequests) await new Promise(resolve => geoQueue.push(resolve));
  else geoRequests++;
  try {
    return await fetchGeo(ip);
  } finally {
    if (geoQueue.length) geoQueue.shift()();
    else geoRequests--;
  }
}

function clearLegacyGeoStorage() {
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith("ip0:geo:")) localStorage.removeItem(key);
    }
  } catch {
    // Storage is unavailable.
  }
}

async function fetchGeo(ip) {
  for (const provider of geoProviders) {
    if (cooldownFor(provider.host) > Date.now()) continue;
    try {
      const { data } = await request({ url: provider.url(ip) });
      const { code, place, network } = provider.read(data);
      const text = [formatPlace(place), ...cleanParts(network)].filter(Boolean).join(" · ");
      if (text) return { text, host: provider.host, flag: flagEmoji(code), code: code || "" };
    } catch (error) {
      if (error.status === 429 || (error.status === 403 && provider.host === "ipapi.is")) {
        const now = Date.now();
        const retryAfter = error.retryAfter?.trim();
        const retryAt = retryAfter && /^\d+$/.test(retryAfter)
          ? now + Number(retryAfter) * 1000
          : Date.parse(retryAfter);
        const fallback = provider.host === "ipapi.is"
          ? error.status === 403 ? now + geoTtlMs : (Math.floor(now / geoTtlMs) + 1) * geoTtlMs
          : now + 60 * 60 * 1000;
        const until = Number.isFinite(retryAt) && retryAt > now ? retryAt : fallback;
        const deadline = Math.max(cooldownFor(provider.host), until);
        geoCooldown.set(provider.host, deadline);
        try { sessionStorage.setItem("ip0:retry:" + provider.host, String(deadline)); } catch {}
      }
    }
  }
  return null;
}

async function lookupGeo(ip) {
  const now = Date.now();
  for (const [key, entry] of geoCache) {
    if (entry.expiresAt <= now) geoCache.delete(key);
  }
  const stored = geoCache.get(ip);
  if (stored) return stored.info;
  if (!pendingGeo.has(ip)) {
    const lookup = queuedGeo(ip).then((info) => {
      if (info) {
        if (geoCache.size >= geoCacheLimit) geoCache.delete(geoCache.keys().next().value);
        geoCache.set(ip, { info, expiresAt: Date.now() + geoTtlMs });
      }
      return info;
    }).finally(() => pendingGeo.delete(ip));
    pendingGeo.set(ip, lookup);
  }
  return pendingGeo.get(ip);
}

async function showGeo(probe) {
  const { row, result, geoFromProbe } = probe;
  const geo = row.querySelector("[data-geo]");
  const text = row.querySelector("[data-geo-text]");
  const source = row.querySelector("[data-geo-source]");
  const flag = row.querySelector("[data-flag]");
  geo.hidden = false;
  if (probe.group === "webrtc") {
    geo.hidden = true;
    return;
  }
  // Private and special-purpose ranges have no meaningful location to look up.
  const reserved = probe.special;
  if (reserved) {
    flag.textContent = "";
    text.textContent = reserved;
    source.textContent = "";
    probe.geo = { text: reserved, flag: "" };
    renderGlance();
    return;
  }
  if (geoFromProbe && result.details.length) {
    // Domestic sources put the country first, e.g. "中国 上海" or ["中国", "上海", …].
    const code = countryOfDetails(result.details);
    flag.textContent = prepareFlag(flagEmoji(code));
    text.textContent = result.details.join(" · ");
    source.textContent = geoFromProbe;
    probe.geo = { text: text.textContent, flag: flag.textContent, code };
    renderVerdict();
    return;
  }
  geo.dataset.loading = "";
  flag.textContent = "";
  probe.geoStatus = "正在查询归属地";
  text.textContent = probe.geoStatus;
  source.textContent = "";
  const info = await lookupGeo(result.ip.split("/")[0]);
  if (probe.result !== result) return;
  delete geo.dataset.loading;
  flag.textContent = prepareFlag(info?.flag ?? "");
  text.textContent = info ? `${result.prefix === undefined ? "" : "网段 "}${info.text}` : "归属地查询失败";
  source.textContent = info?.host ?? "";
  probe.geoStatus = info ? "" : "归属地查询失败";
  probe.geo = info;
  renderVerdict();
}

function showNotes(probe) {
  const details = probe.row.querySelector("[data-details]");
  details.textContent = notesFor(probe);
  details.hidden = !details.textContent;
}

function setSample(probe, sample) {
  probe.sample = sample;
  const note = probe.row.querySelector("[data-sample-note]");
  const warning = sample.state === "changed" || sample.state === "failed";
  note.hidden = !warning;
  note.toggleAttribute("data-warning", warning);
  note.textContent = warning ? sampleDescriptions[sample.state] + "，仅显示首次结果" : "";
}

function setLatency(element, first, sample = { state: "pending" }) {
  element.hidden = first === undefined;
  if (first === undefined) return;
  const value = element.querySelector("[data-latency-value]");
  const extra = element.querySelector("[data-latency-first]");
  const matched = sample.state === "matched";
  value.textContent = matched ? `复测 ${sample.ms} ms` : `首次 ${first} ms`;
  extra.textContent = matched ? `首次 ${first} ms` : "";
  element.dataset.speed = sample.state === "pending" ? "pending" : speedOf(matched ? sample.ms : first, matched);
  element.title = `${sampleDescriptions[sample.state]}。首次请求 ${first} ms`;
}

let finished = 0;
function markFinished() {
  finished += 1;
  progress.style.setProperty("--done", finished / mainRows.length);
  summaryProgress.textContent = ` · 已完成 ${finished} / ${mainRows.length}`;
}

function fallbackNotes(outcome, providers) {
  const notes = [];
  for (let index = 0; index < outcome.index; index += 1) {
    const reason = outcome.failures.get(index)?.message ?? "备用结果返回时仍未完成";
    notes.push(`${hostOf(providers[index])}：${reason}`);
  }
  if (notes.length) notes.push(`已改用 ${hostOf(outcome.provider)}`);
  // Only worth saying when a domain-based primary fell back to an IP literal.
  if (outcome.provider.literal && !providers[0].literal) notes.push("经 IP 地址访问，不受按域名分流的规则影响");
  if (!outcome.provider.literal && providers[0].literal) notes.push("按 IP 地址探测失败，改经域名访问，可能命中不同的分流规则");
  return notes;
}

// Analytics, the offline copy and the speed test wait until every measurement has ended.
let activeProbes = 0;
function measurementStarted() {
  activeProbes += 1;
  window.ip0MeasurementsDone = false;
}
function measurementEnded() {
  activeProbes -= 1;
  if (activeProbes) return;
  window.ip0MeasurementsDone = true;
  document.dispatchEvent(new Event("ip0:measurements-done"));
}

// One timer refreshes every running row's elapsed time; per-row 100 ms timers caused
// hundreds of style recalculations on slow phones.
const tickers = new Set();
let tickTimer = null;
function startTicker(tick) {
  tickers.add(tick);
  tick();
  tickTimer ??= setInterval(() => tickers.forEach((each) => each()), 250);
}
function stopTicker(tick) {
  tickers.delete(tick);
  if (!tickers.size && tickTimer !== null) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

async function testProbe(probe, race, round, onDone) {
  const { row, group, providers } = probe;
  const card = row.closest(".card");
  const status = row.querySelector("[data-status]");
  const latency = row.querySelector("[data-latency]");
  const source = row.querySelector("[data-source]");
  const readout = row.querySelector("[data-ip]");
  const geo = row.querySelector("[data-geo]");
  const copy = row.querySelector("[data-copy]");
  resetCopy(copy, row.querySelector(".copy-address"));
  probe.sampling?.abort();
  const sampling = new AbortController();
  probe.sampling = sampling;
  measurementStarted();
  probe.round = round;
  probe.result = null;
  probe.geo = null;
  probe.geoStatus = "";
  probe.special = "";
  probe.failure = "";
  probe.provider = null;
  setSample(probe, { state: "pending" });
  probe.notes = [];
  probe.compareNotes = [];
  showNotes(probe);
  probe.state = row.dataset.state = "loading";
  renderVerdict();
  card.dataset.busy = "";
  readout.textContent = "";
  geo.hidden = true;
  delete geo.dataset.loading;
  copy.disabled = true;
  setLatency(latency);

  const started = performance.now();
  let label = "";
  const tick = () => {
    if (round !== currentRound) return;
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    setStatus(status, `${label}检测中 ${seconds} s`, "loading");
  };
  startTicker(tick);
  let measurement;

  try {
    const outcome = await race(probe, (index, provider) => {
      if (round !== currentRound) return;
      setSource(source, provider);
      label = index ? `备用 ${index}/${providers.length - 1} · ` : "";
      tick();
    });
    stopTicker(tick);
    if (round !== currentRound) {
      outcome.result?.dispose?.();
      return false;
    }
    const kind = group === "google" ? "网段" : " IP";

    if (!outcome.result) {
      probe.state = row.dataset.state = "error";
      readout.textContent = "—";
      const mismatch = group === "aws" && probe.family === "IPv6" && outcome.failures.get(0)?.family === "IPv4";
      probe.failure = group === "webrtc" ? "未验证" : mismatch ? "IPv6 未验证" : "未测到" + kind;
      setStatus(status, probe.failure, mismatch ? "" : "error");
      probe.notes = providers.map((provider, index) => `${hostOf(provider)}：${outcome.failures.get(index)?.message ?? "未响应"}`);
      showNotes(probe);
      renderVerdict();
      return false;
    }

    const { result, provider, index } = outcome;
    probe.result = result;
    probe.geoFromProbe = provider.geo ? hostOf(provider) : "";
    setSource(source, provider);
    probe.provider = provider;
    probe.state = row.dataset.state = "success";
    probe.special = reservedLabel(result);
    row.dataset.fresh = "";
    setTimeout(() => delete row.dataset.fresh, 400);
    readout.textContent = result.ip;
    if (probe.special) setStatus(status, "特殊用途地址", "partial");
    else setStatus(status, index ? `备用端点取得${kind}` : `已取得${kind}`, "success");
    copy.disabled = false;
    probe.notes = fallbackNotes(outcome, providers);
    showNotes(probe);
    renderVerdict();
    setLatency(latency, result.latency);
    void showGeo(probe);
    measurement = measureAgain(provider, result, sampling.signal).then((sample) => {
      if (probe.result !== result || round !== currentRound) return;
      setSample(probe, sample);
      setLatency(latency, result.latency, sample);
      if (sample.state === "changed") renderVerdict();
    });
    return true;
  } finally {
    stopTicker(tick);
    if (!card.querySelector('[data-state="loading"]')) delete card.dataset.busy;
    void Promise.resolve(measurement).finally(() => {
      if (probe.sampling === sampling) probe.sampling = null;
      measurementEnded();
    });
    onDone();
  }
}

// Google only reveals a subnet, so say which full address from the other columns it covers.
function compareGoogle(probes) {
  for (const google of probes.filter((probe) => probe.group === "google" && probe.result && !probe.special)) {
    const peers = probes.filter((probe) => ["domestic", "overseas"].includes(probe.group) && probe.family === google.family && probe.result && !probe.special);
    const matches = peers.filter((peer) => contains(google.result, peer.result));
    if (matches.length) {
      google.compareNotes = matches.map((peer) => `${groups[peer.group]}出口落在此网段`);
    } else if (peers.length) {
      google.compareNotes = [`${peers.map((peer) => groups[peer.group]).join("、")}出口${peers.length > 1 ? "均" : ""}不在此网段`];
    } else {
      google.compareNotes = [];
    }
    showNotes(google);
  }
}

function tally(rows) {
  const received = rows.filter((probe) => probe.result).length;
  const state = received === rows.length ? "success" : received ? "partial" : "error";
  return { text: `${received} / ${rows.length}`, state };
}

function updateMainSummary(prefix) {
  const ipv4 = tally(mainRows.filter((probe) => probe.family === "IPv4"));
  const ipv6 = tally(mainRows.filter((probe) => probe.family === "IPv6"));
  summary.textContent = checkedSummary = `${prefix} · IPv4 已取得 ${ipv4.text} · IPv6 已取得 ${ipv6.text}`;
}

// Results describe the network at the time of the check. Say so when someone returns to an old page.
// When the connection comes back, check again unasked only if there is no result to lose.
const staleMs = 10 * 60 * 1000;
let checkedAt = 0;
let checkedSummary = "";
function noteStale() {
  if (!checkedAt || document.hidden || panelBusy("main")) return;
  const minutes = Math.floor((Date.now() - checkedAt) / 60000);
  if (minutes * 60000 < staleMs) return;
  summary.textContent = `${checkedSummary} · 这是 ${minutes < 120 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时`}前的结果，网络可能已变化，建议重新检测`;
}
const nothingMeasured = () => mainRows.every((probe) => !probe.result);
function onOnline() {
  if (checkedAt && nothingMeasured()) runChecks();
}

const runningPanels = new Set();
const retryingCards = new Set();
const retryButtons = [];
let currentRound = 0;
let extraRoundRequested = 0;
let webrtcEnabled = false;
let webrtcPending = false;
// A running speed test fills the line, so latencies measured meanwhile would be meaningless.
let speedRunning = false;
const visibleExtraRows = () => extraRows.filter(({ group }) => webrtcEnabled || group !== "webrtc");

const panelFor = (card) => card.closest("#extra-panel") ? "extra" : "main";
function panelBusy(panel) {
  return runningPanels.has(panel) || [...retryingCards].some((card) => panelFor(card) === panel);
}

// Disabling the focused button drops keyboard focus to <body>; give it back once the button
// is usable again, unless the person has moved on in the meantime.
function setDisabled(button, disabled) {
  if (disabled && !button.disabled && document.activeElement === button) button.dataset.refocus = "";
  button.disabled = disabled;
  if (!disabled && button.dataset.refocus !== undefined) {
    delete button.dataset.refocus;
    if (!document.activeElement || document.activeElement === document.body) button.focus({ preventScroll: true });
  }
}

// A queued round re-checks the whole extra panel; one more retry before it would only delay it.
function canRetry(card) {
  const panel = panelFor(card);
  return !runningPanels.has(panel) && !retryingCards.has(card) && !(panel === "extra" && extraRoundRequested)
    && (card.id !== "webrtc" || webrtcEnabled);
}

function updateControls() {
  setDisabled(refresh, panelBusy("main") || speedRunning);
  setDisabled(runDns, dns.state === "loading" || speedRunning);
  refresh.title = speedRunning ? "测速结束或停止后才能重新检测，以免延迟失真" : "";
  for (const button of retryButtons) {
    const card = button.closest(".card");
    setDisabled(button, speedRunning || !canRetry(card));
  }
  if (runningPanels.has("main") || [...retryingCards].some((card) => card.closest("#ipv6-panel"))) {
    setStatus(ipv6Count, "检测中", "loading");
  } else {
    const ipv6 = tally(mainRows.filter((probe) => probe.family === "IPv6"));
    // Most often the network simply has no IPv6, which is not an error to alarm people with.
    if (ipv6.state === "error") setStatus(ipv6Count, "未检测到 IPv6");
    else setStatus(ipv6Count, `${ipv6.text} 已取得`, ipv6.state);
  }
  if (panelBusy("extra") || extraRoundRequested) {
    setStatus(extraCount, "检测中", "loading");
  } else {
    const rows = visibleExtraRows();
    const extra = tally(rows);
    // Without IPv6 those rows can never fill, so a warning colour would alarm people for nothing.
    const noIPv6 = extra.state === "partial" && !panelBusy("main") && rows.every(({ family, result }) => family === "IPv6" || result)
      && ![...rows, ...mainRows].some(({ family, result }) => family === "IPv6" && result);
    setStatus(extraCount, `${extra.text} 已取得${noIPv6 ? " · 无 IPv6" : ""}`, noIPv6 ? "" : extra.state);
  }
}

function checkRows(rows, panel, round, onDone = () => {}) {
  // Remember what this re-check replaces (see changeLine in report.js); rows left alone have no comparison.
  if (panel === "main") {
    for (const probe of mainRows) {
      if (rows.includes(probe)) probe.previous = probe.result ?? (probe.state === "error" ? {} : null);
      else if (retryingCards.size < 2) probe.previous = null; // Overlapping retries share one comparison.
    }
  }
  const starts = new Map([...early].map(([url, { started }]) => [url, started]));
  const stun = createStunPool(requestStun);
  const race = createProbeRunner((provider, signal) => fetchAddress(provider, signal, stun), hedgeMs, (provider) => {
    const started = starts.get(provider.url);
    return started === undefined ? 0 : performance.now() - started;
  });
  const checks = rows.map((probe) => testProbe(probe, race, round, () => {
    if (panel === "main") compareGoogle(mainRows);
    onDone();
  }));
  if (panel === "main") compareGoogle(mainRows);
  return Promise.all(checks);
}

async function runMainChecks(round) {
  runningPanels.add("main");
  updateControls();
  refresh.textContent = "检测中…";
  finished = 0;
  progress.style.setProperty("--done", 0);
  progress.dataset.state = "running";
  summary.textContent = "正在检测";
  summaryProgress.textContent = ` · 已完成 0 / ${mainRows.length}`;
  const started = Math.min(performance.now(), ...mainRows.map(({ providers }) =>
    early.get(providers[0].url)?.started ?? Infinity));
  try {
    await checkRows(mainRows, "main", round, markFinished);
    updateMainSummary(navigator.onLine === false && nothingMeasured() ? "设备当前离线，联网后会重新检测"
      : `检测完成，用时 ${((performance.now() - started) / 1000).toFixed(1)} s`);
    checkedAt = Date.now(); // A single card's retry leaves the other results as old as they were.
  } finally {
    summaryProgress.textContent = "";
    progress.dataset.state = "done";
    refresh.textContent = "重新检测";
    runningPanels.delete("main");
    updateControls();
  }
}

// The DNS check sends nothing until its button is pressed, and each press checks once. A new round
// drops the old answer, because the network may have changed since.
let dns = noDns;
let dnsRequest = null;
function clearDns() {
  if (dns === noDns) return;
  dnsRequest?.abort();
  dns = noDns;
  dnsList.replaceChildren();
  setStatus(dnsStatus, "出口已重新检测，DNS 需要再点一次");
  runDns.textContent = "检测 DNS 出口";
}

function addResolvers({ text, flag, ips }) {
  const item = document.createElement("li");
  const place = document.createElement("p");
  place.className = "geo";
  const icon = document.createElement("span");
  icon.className = "flag";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = prepareFlag(flag);
  place.append(icon, text);
  const addresses = document.createElement("p");
  addresses.className = "details";
  addresses.textContent = ips.slice(0, 3).join("、") + (ips.length > 3 ? ` 等 ${ips.length} 台` : "");
  item.append(place, addresses);
  dnsList.append(item);
}

async function checkDns() {
  if (dns.state === "loading" || speedRunning) return;
  resetReports();
  const controller = dnsRequest = new AbortController();
  const { signal } = controller;
  dns = { state: "loading", servers: [], failure: "" };
  dnsList.replaceChildren();
  setStatus(dnsStatus, "正在检测…");
  runDns.textContent = "检测中…";
  measurementStarted();
  updateControls();
  renderVerdict();
  let next;
  try {
    const servers = await findResolvers(dnsExit, {
      ask: async (provider) => (await request(provider, signal)).data,
      // no-cors allows no other redirect mode. The answer is opaque and not needed.
      touch: (url) => fetch(url, { ...fetchOptions, mode: "no-cors", redirect: "follow", signal }).catch(() => undefined),
    });
    next = { state: "success", servers, failure: "" };
  } catch (error) {
    next = { state: "error", servers: [], failure: `没有测到（${dnsExit.host}：${error.message}）` };
  } finally {
    measurementEnded();
  }
  if (signal.aborted) return; // A new round dropped this check, and another may already be running.
  dns = next;
  if (dns.failure) setStatus(dnsStatus, dns.failure);
  runDns.textContent = "再测一次";
  groupResolvers(dns.servers).forEach(addResolvers);
  updateControls();
  renderVerdict();
}

function startQueuedExtra() {
  if (panelBusy("extra") || speedRunning) return;
  if (extraRoundRequested) {
    const round = extraRoundRequested;
    extraRoundRequested = 0;
    webrtcPending = false;
    void runExtraChecks(round);
  } else if (webrtcPending) {
    webrtcPending = false;
    const card = document.getElementById("webrtc");
    void retryCard(card, card.querySelector(".retry"));
  }
}

async function runExtraChecks(round) {
  runningPanels.add("extra");
  updateControls();
  try {
    await checkRows(visibleExtraRows(), "extra", round);
  } finally {
    runningPanels.delete("extra");
    startQueuedExtra();
    updateControls();
  }
}

function runChecks(firstRun = false) {
  if (panelBusy("main") || speedRunning) return;
  const round = ++currentRound;
  resetReports();
  clearDns();
  if (panelBusy("extra")) {
    // Old requests may drain in the background; remove every stale readout now.
    for (const p of visibleExtraRows()) {
      const { row } = p;
      p.result = null;
      p.sampling?.abort();
      const button = row.querySelector("[data-copy]");
      resetCopy(button, row.querySelector(".copy-address"));
      button.disabled = true;
      row.dataset.state = "idle";
      row.querySelector("[data-ip]").textContent = "—";
      setStatus(row.querySelector("[data-status]"), "本轮等待检测");
      for (const el of row.querySelectorAll("[data-geo],[data-details],[data-latency],[data-sample-note]")) el.hidden = true;
      row.querySelector("[data-source]").textContent = "—";
    }
  }
  extraRoundRequested = round;
  void runMainChecks(round);
  // On page load the folded panel (sandbox iframes, WebRTC) is set up one task later, so the
  // loading screen can hand over sooner. Its early requests are already in flight.
  if (firstRun) setTimeout(startQueuedExtra);
  else startQueuedExtra();
}

// Re-run only the rows inside one card.
async function retryCard(card, button) {
  const panel = panelFor(card);
  if (!canRetry(card)) return;
  const rows = addressRows.filter((probe) => card.contains(probe.row));
  resetReports();
  retryingCards.add(card);
  if (panel === "main") {
    summary.textContent = "正在重新检测…";
  }
  button.dataset.spinning = "";
  updateControls();
  try {
    await checkRows(rows, panel, currentRound);
  } finally {
    delete button.dataset.spinning;
    retryingCards.delete(card);
    startQueuedExtra();
    if (panel === "main" && !panelBusy("main")) {
      updateMainSummary("重新检测完成");
    }
    updateControls();
  }
}

function resetCopy(button, field) {
  button.copyRequest = null;
  clearTimeout(button.resetTimer);
  if (button.dataset.label) button.textContent = button.dataset.label;
  field.hidden = true;
  field.value = "";
}

// In-app browsers often lack the Clipboard API or refuse it, while the old command still works.
function copySelection() {
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

async function copyText(button, text, field) {
  button.dataset.label ??= button.textContent;
  resetCopy(button, field);
  const request = Symbol();
  button.copyRequest = request;
  copyFeedback.textContent = "";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (button.copyRequest !== request) return;
    field.value = text;
    field.hidden = false;
    field.focus();
    field.select();
    field.setSelectionRange(0, text.length); // select() alone does nothing for read-only fields on older iOS.
    if (!copySelection()) {
      button.textContent = "请手动复制";
      copyFeedback.textContent = "无法访问剪贴板，已选中文本，请手动复制。";
      return;
    }
    field.hidden = true;
    field.value = "";
    button.focus({ preventScroll: true });
  }
  if (button.copyRequest !== request) return;
  button.textContent = "已复制";
  copyFeedback.textContent = "已复制到剪贴板。";
  button.resetTimer = setTimeout(() => (button.textContent = button.dataset.label), 1600);
}

const glanceGroups = ["domestic", "overseas", "google"];
const glanceItems = new Map();

function renderVerdict() {
  const lines = verdictFor(addressRows, currentRound, undefined, dns);
  const route = lines[0].route ?? "unknown";
  if (routeSummary.dataset.route !== route) {
    routeSummary.dataset.route = route;
    routeSummary.querySelector("strong").textContent = routingText[route];
  }
  // The list is a polite live region: touch only the lines that changed, so a screen reader
  // announces each new finding once instead of re-reading the whole diagnosis.
  const items = verdictList.children;
  lines.forEach(({ tone, text }, index) => {
    let item = items[index];
    if (!item) {
      item = document.createElement("li");
      verdictList.append(item);
    }
    if (item.dataset.tone !== tone) item.dataset.tone = tone;
    if (item.textContent !== text) item.textContent = text;
  });
  while (items.length > lines.length) items[items.length - 1].remove();
  // The diagnosis is far above these two cards, so repeat their conclusion where the button was pressed.
  for (const probe of extraRows.filter(({ group, round }) => group === "webrtc" && round === currentRound)) {
    probe.compareNotes = lines.filter(({ webrtc, note }) => note && webrtc === probe.family).map(({ note }) => note);
    showNotes(probe);
  }
  if (dns.state === "success") {
    const found = lines.find((line) => line.dns);
    const text = `测到 ${dns.servers.length} 台 DNS 服务器${found ? `。${found.text}` : ""}`;
    if (dnsStatus.textContent !== text) setStatus(dnsStatus, text, found?.tone);
  }
  renderGlance();
}

function renderGlance() {
  for (const group of glanceGroups) {
    const probe = mainRows.find((row) => row.group === group && row.family === "IPv4");
    if (!glanceItems.has(group)) {
      const link = document.createElement("a");
      link.className = "glance-item";
      link.href = `#${group}`;
      const flag = document.createElement("span");
      flag.className = "flag";
      flag.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "glance-name";
      name.textContent = groups[group];
      const ip = document.createElement("span");
      ip.className = "glance-ip";
      link.append(flag, name, ip);
      glance.append(link);
      glanceItems.set(group, { link, flag, ip });
    }
    const { link, flag, ip } = glanceItems.get(group);
    link.dataset.state = probe.row.dataset.state ?? "loading";
    flag.textContent = probe.geo?.flag ?? "";
    ip.textContent = probe.result?.ip ?? (probe.row.dataset.state === "error" ? "未测到" : "检测中…");
  }
}

function resetReports() {
  for (const button of [copyAll, copySafe]) resetCopy(button, copyReport);
  copyFeedback.textContent = "";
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
  button.setAttribute("aria-label", `重新检测“${heading.textContent}${card.closest("#ipv6-panel") ? " IPv6" : ""}”`);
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
  const field = row.querySelector(".copy-address");
  field.setAttribute("aria-label", `${groups[group]} ${family} 手动复制`);
  const probe = { row, group, family, providers };
  button.addEventListener("click", () => {
    if (probe.round === currentRound && probe.result) void copyText(button, probe.result.ip, field);
  });
  card.querySelector("[data-slot]").append(row);
  addRetryButton(card);
  return probe;
}

// Apple and Android draw flag emoji natively; elsewhere (mostly Windows) the 78 KB
// Twemoji flag font is enabled. A flag drawn in colour has strongly red pixels for 🇨🇳.
function needsFlagFont() {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 20;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.font = "16px sans-serif";
    context.textBaseline = "top";
    context.fillText("\u{1F1E8}\u{1F1F3}", 0, 0);
    const pixels = context.getImageData(0, 0, 20, 20).data;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] > 180 && pixels[index + 1] < 90 && pixels[index + 2] < 90) return false;
    }
    return true;
  } catch {
    return true;
  }
}
// Checked when the first flag is shown, not during startup: drawing an emoji can load a font.
let flagFontChecked = false;
function prepareFlag(emoji) {
  if (emoji && !flagFontChecked) {
    flagFontChecked = true;
    if (needsFlagFont()) document.documentElement.classList.add("flag-font");
  }
  return emoji;
}

// The header's 强制刷新 replaces the site itself, unlike 重新检测. See refresh.js, fetched when it is pressed.
const releaseKey = "ip0:release";
const currentRelease = () => [document.querySelector('script[type="module"][src]'), document.querySelector('link[rel="preload"][as="style"]')]
  .map((element) => element?.src || element?.href || "").sort().join(" ");
const loadRefresh = retryableModule((suffix) => import("./refresh.a3f0bfd892.js" + suffix));

async function forceRefresh() {
  // aria-disabled instead of disabled: the button keeps its focus, and a second tap does nothing.
  if (siteRefresh.getAttribute("aria-disabled") === "true") return;
  const label = siteRefresh.querySelector("span");
  const settle = (text) => {
    siteRefresh.removeAttribute("aria-disabled");
    label.textContent = "强制刷新";
    siteRefreshStatus.textContent = text;
  };
  siteRefresh.setAttribute("aria-disabled", "true");
  label.textContent = "刷新中…";
  siteRefreshStatus.textContent = "正在下载最新版…";
  try {
    if (navigator.onLine === false) throw new Error("offline");
    const { refreshSite } = await loadRefresh();
    const release = await refreshSite({
      home: new URL("/", location.origin).href, fetch: fetch.bind(window), caches: window.caches, crypto: window.crypto, serviceWorker: navigator.serviceWorker,
    });
    try { sessionStorage.setItem(releaseKey, release); } catch {}
  } catch {
    settle(navigator.onLine === false ? "设备当前离线，页面保持原样。联网后可以再试。" : "没能下载到最新版，页面保持原样。请稍后再试。");
    return;
  }
  siteRefreshStatus.textContent = "已下载，正在重新打开…";
  setTimeout(() => settle("页面没有自动重新打开，请手动刷新一次。"), 10000); // Some in-app browsers ignore reload().
  location.reload();
}

// After the reload, check which release opened instead of assuming that it worked.
function reportRefresh() {
  let expected = null;
  try {
    expected = sessionStorage.getItem(releaseKey);
    sessionStorage.removeItem(releaseKey);
  } catch {}
  if (expected === null) return;
  const current = expected === currentRelease();
  siteRefreshStatus.textContent = current ? "已强制刷新，现在是最新版。" : "浏览器打开的仍是旧版，请关闭页面后重新打开。";
  if (current) setTimeout(() => (siteRefreshStatus.textContent = ""), 8000);
}

let addressRows, mainRows, extraRows;
// Do not dismiss the upgrade instructions on a browser that can parse modules
// but lacks a required API.
if (!window.ip0Legacy) startApp();

function startApp() {
  addressRows = Object.entries(probes).flatMap(([group, families]) =>
    Object.entries(families).map(([family, providers]) => addAddressRow(group, family, providers)),
  );
  mainRows = addressRows.filter((probe) => !extraGroups.includes(probe.group));
  extraRows = addressRows.filter((probe) => extraGroups.includes(probe.group));

  // Two empty rows would look like a check that is still waiting; they appear once it is enabled.
  const webrtcSlot = document.querySelector("#webrtc [data-slot]");
  webrtcSlot.hidden = true;

  renderVerdict();
  glance.hidden = false;
  for (const button of [copyAll, copySafe]) {
    button.addEventListener("click", () => {
      resetReports();
      const safe = button === copySafe;
      const text = reportText(addressRows, {
        safe, round: currentRound, webrtcEnabled, dns,
        busy: panelBusy("main") || panelBusy("extra") || !!extraRoundRequested,
      });
      void copyText(button, safe ? text : text + "\n\n" + location.origin + "/", copyReport);
    });
  }
  // The first localStorage access can wait on disk; nothing depends on this cleanup.
  if ("requestIdleCallback" in window) requestIdleCallback(clearLegacyGeoStorage, { timeout: 3000 });
  else setTimeout(clearLegacyGeoStorage, 1000);
  enableWebrtc.addEventListener("click", () => {
    webrtcEnabled = true;
    // Hiding the focused button would drop focus to <body>; continue from the card heading.
    if (document.activeElement === enableWebrtc) {
      const heading = document.querySelector("#webrtc-title");
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    enableWebrtc.hidden = true;
    webrtcSlot.hidden = false;
    webrtcPending = true;
    startQueuedExtra();
  }, { once: true });
  runDns.addEventListener("click", checkDns);
  siteRefresh.hidden = false;
  siteRefresh.addEventListener("click", forceRefresh);
  reportRefresh();
  // Fetch the controls only after someone opens a card. Starting a test is
  // still a separate action; a retry only recovers the controls.
  const loadSpeed = retryableModule((suffix) => import("./speed.85d4ca319d.js" + suffix));
  const speedCards = [...document.querySelectorAll("[data-speed-engine]")].map((card) => {
    const status = card.querySelector("[data-speed-status]");
    return { card, status, readyText: status.textContent, retry: card.querySelector("[data-speed-retry]") };
  });
  let speedState = "idle";
  async function prepareSpeed() {
    if (speedState === "ready" || speedState === "loading") return;
    speedState = "loading";
    for (const { status, retry } of speedCards) {
      status.textContent = "正在加载测速组件…";
      retry.setAttribute("aria-disabled", "true");
    }
    let failure;
    try {
      (await loadSpeed()).initSpeed();
      speedState = "ready";
    } catch (error) {
      failure = error;
      speedState = "failed";
    }
    for (const { card, status, readyText, retry } of speedCards) {
      retry.removeAttribute("aria-disabled");
      if (failure) {
        status.textContent = failure.name === "TimeoutError"
          ? "测速组件加载超时。可以在此重试。"
          : "测速组件未能加载。可以在此重试。";
        retry.hidden = false;
      } else {
        status.textContent = readyText;
        if (document.activeElement === retry && card.open) card.querySelector("[data-speed-start]").focus({ preventScroll: true });
        retry.hidden = true;
      }
    }
  }
  for (const { card, retry } of speedCards) {
    retry.addEventListener("click", prepareSpeed);
    card.addEventListener("toggle", () => {
      if (card.open && speedState === "idle") void prepareSpeed();
    });
  }
  // A closed <details> stops style updates for its content, so the rule in style.css that keeps
  // loading animations out of closed panels cannot end one that was already running when the
  // panel closed. Reading the computed style applies that rule, and the browser stops it.
  for (const panel of [document.querySelector("#ipv6-panel"), document.querySelector("#extra-panel")]) {
    panel.addEventListener("toggle", () => {
      if (panel.open) return;
      for (const animation of panel.getAnimations({ subtree: true })) {
        const { target, pseudoElement } = animation.effect ?? {};
        if (target) void getComputedStyle(target, pseudoElement).animationName;
      }
    });
  }
  refresh.addEventListener("click", () => runChecks());
  document.addEventListener("ip0:speed", ({ detail }) => {
    speedRunning = detail;
    startQueuedExtra(); // WebRTC enabled during the test, or a round that was still queued.
    updateControls();
  });
  document.addEventListener("visibilitychange", noteStale);
  addEventListener("pageshow", noteStale);
  addEventListener("online", onOnline);
  runChecks(true);
  // The inline loading script attaches style.css. If something blocked that script, attach it here.
  const preloadedStyle = document.querySelector('link[rel="preload"][as="style"]');
  if (preloadedStyle && !document.querySelector(`link[rel="stylesheet"][href="${preloadedStyle.href}"]`)) {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = preloadedStyle.href;
    document.head.append(sheet);
  }
  document.dispatchEvent(new Event("ip0:ready"));

  // Once the checks finish, keep a copy of the page so the next visit paints without waiting for the network.
  // Registering after the checks keeps the extra downloads out of the measured latencies.
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    document.addEventListener("ip0:measurements-done", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }, { once: true });
  }
}
