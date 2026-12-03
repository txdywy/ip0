import { extraGroups, geoProviders, groups, probes } from "./endpoints.1ab5f6e0db.js";
import { cleanParts, contains, countryCode, diagnose, flagEmoji, formatPlace, getAddress, reservedLabel, speedOf } from "./lib.cbf536884c.js";
import { createProbeRunner } from "./probe-runner.91d26f0981.js";
import { applyStatic, getLocale, list, locales, pickLocale, setLocale, storageKey, t } from "./i18n.a3a69d1099.js";

// Language: the inline script in index.html already chose it (window.ip0Locale) so the
// loading screen speaks it too; the same rules apply if that script did not run.
function storedLocale() {
  try {
    return localStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}
setLocale(window.ip0Locale ?? pickLocale({
  query: new URLSearchParams(location.search).get("lang") ?? "",
  stored: storedLocale(),
  languages: navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean),
}));
document.documentElement.lang = getLocale();
document.title = t("title");
document.querySelector('meta[name="description"]')?.setAttribute("content", t("meta.description"));
applyStatic(document);
applyStatic(document.querySelector("#address-row").content);

// Switching reloads the page, so every message, location lookup and report comes out in one language.
const languagePicker = document.querySelector("#lang");
for (const { code, name } of locales) languagePicker.add(new Option(name, code, false, code === getLocale()));
languagePicker.addEventListener("change", () => {
  const code = languagePicker.value;
  try {
    localStorage.setItem(storageKey, code);
  } catch {
    // Private mode: the ?lang= parameter below still carries the choice.
  }
  const url = new URL(location.href);
  if (url.searchParams.has("lang") || storedLocale() !== code) url.searchParams.set("lang", code);
  location.assign(url);
});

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
const glance = document.querySelector("#glance");
const copyAll = document.querySelector("#copy-all");
const copyReport = document.querySelector("#copy-report");
const copyFeedback = document.querySelector("#copy-feedback");
const enableWebrtc = document.querySelector("#enable-webrtc");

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

// The sandbox owns the network timing. It takes another sample only when this endpoint wins.
async function requestFrame(url, signal) {
  const iframe = document.createElement("iframe");
  iframe.hidden = true;
  iframe.title = t("frame.title");
  iframe.sandbox = "allow-scripts";
  iframe.referrerPolicy = "no-referrer";
  iframe.src = "./probe/";
  const errors = { timeout: t("err.timeout"), network: t("err.network"), blocked: t("err.blocked") };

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
        finish(signal.reason);
      }
      function sendProbe() {
        if (sent) return;
        sent = true;
        clearTimeout(timer);
        // Give the child time to report its own timeout and measured duration.
        timer = setTimeout(() => finish(new Error(t("err.timeout"))), timeoutMs + 250);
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
        timer = setTimeout(() => finish(new Error(t("err.frameLoad"))), frameLoadMs);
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
// Returns as soon as an address of the wanted family arrives.
function requestStun(url, signal, family) {
  return new Promise((resolve, reject) => {
    let connection;
    try {
      connection = new RTCPeerConnection({ iceServers: [{ urls: url }] });
    } catch {
      reject(new Error(t("err.noWebrtc")));
      return;
    }
    const addresses = new Set();
    let done = false;
    let timer;
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      connection.close();
      if (error) reject(error);
      else resolve([...addresses]);
    }
    function onAbort() {
      finish(signal.reason);
    }
    connection.addEventListener("icecandidate", ({ candidate }) => {
      if (!candidate) return finish();
      if (candidate.type === "srflx" && candidate.address) {
        addresses.add(candidate.address);
        if (getAddress(candidate.address)?.family === family) finish();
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
        finish(new Error(t("err.webrtcConnect")));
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
    return new Uint8Array(await response.arrayBuffer());
  },
  jsonp(url, signal) {
    // The provider returns JSONP. An opaque-origin iframe keeps it outside the app.
    // The error listener reports a failed script load at once instead of waiting for the timeout.
    const callback = 'function receiveProbe(data) { parent.postMessage({ type: "ip0-domestic-ipv6", ip: data.ip }, "*"); } addEventListener("error", function (event) { if (event.target instanceof HTMLScriptElement) parent.postMessage({ type: "ip0-domestic-ipv6", failed: true }, "*"); }, true);';
    const callbackHash = "sha256-V79b5CLenettIUM8SDpS8EBzN3ffZwOVe74jU6Rsb7Y=";
    const iframe = document.createElement("iframe");
    iframe.hidden = true;
    iframe.title = t("jsonp.title");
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

const hostOf = (provider) => provider.host ?? new URL(provider.url).hostname;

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
    if (signal?.aborted || outcome.error === "cancelled") throw new Error(t("err.cancelled"));
    if (outcome.error === "timeout") throw new Error(t("err.timeout"));
    if (outcome.error) throw new Error(t("err.networkAfter", { s: (outcome.ms / 1000).toFixed(1) }));
    if (!outcome.ok) throw new Error(`HTTP ${outcome.status}`);
    let data;
    try {
      data = provider.request === "text" ? outcome.body : JSON.parse(outcome.body);
    } catch {
      throw new Error(t("err.format"));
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
  if (provider.request === "frame") return requestFrame(provider.url, signal);
  if (provider.request === "stun") {
    const started = performance.now();
    const data = await requestStun(provider.url, signal, provider.stack);
    return { data, ms: Math.round(performance.now() - started) };
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, timeoutMs);
  const started = performance.now();
  try {
    const data = await requesters[provider.request ?? "json"](provider.url, controller.signal);
    return { data, ms: Math.round(performance.now() - started) };
  } catch (error) {
    if (signal?.aborted) throw new Error(t("err.cancelled"));
    if (controller.signal.aborted) throw new Error(t("err.timeout"));
    // Elapsed time tells a quick refusal or reset apart from a connection that hangs.
    if (error instanceof TypeError) throw new Error(t("err.networkAfter", { s: ((performance.now() - started) / 1000).toFixed(1) }));
    if (error instanceof SyntaxError) throw new Error(t("err.format"));
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}

function readAddress(provider, data) {
  const { ip, details, extra } = provider.read(data);
  const address = getAddress(ip);
  if (!address) throw new Error(t("err.noIp"));
  return { ...address, details: cleanParts(details), extra: cleanParts(extra) };
}

async function fetchAddress(provider, signal) {
  const { data, ms, repeat, dispose } = await request(provider, signal);
  try {
    return { ...readAddress(provider, data), latency: ms, repeat, dispose };
  } catch (error) {
    dispose?.();
    throw error;
  }
}

async function measureAgain(provider, result, signal) {
  if (provider.request === "jsonp" || provider.request === "stun" || provider.quota) return { state: "skipped" };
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
    if (geoCooldown.get(provider.host) > Date.now()) continue;
    try {
      const { data } = await request({ url: provider.url(ip) });
      const { code, place, network } = provider.read(data);
      const text = [formatPlace(place), ...cleanParts(network)].filter(Boolean).join(" · ");
      if (text) return { text, host: provider.host, flag: flagEmoji(code) };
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
        geoCooldown.set(provider.host, retryAt > now ? retryAt : fallback);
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
    const lookup = fetchGeo(ip).then((info) => {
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
  // Private and special-purpose ranges have no meaningful location to look up.
  const reserved = reservedLabel(result);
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
    const country = result.details[0].split(/\s+/)[0];
    const code = countryCode(country);
    flag.textContent = flagEmoji(code);
    text.textContent = result.details.join(" · ");
    source.textContent = geoFromProbe;
    probe.geo = { text: text.textContent, flag: flag.textContent };
    renderGlance();
    return;
  }
  geo.dataset.loading = "";
  flag.textContent = "";
  text.textContent = t("geo.loading");
  source.textContent = "";
  const info = await lookupGeo(result.ip.split("/")[0]);
  if (probe.result !== result) return;
  delete geo.dataset.loading;
  flag.textContent = info?.flag ?? "";
  text.textContent = info ? (result.prefix === undefined ? info.text : t("geo.subnet", { text: info.text })) : t("geo.failed");
  source.textContent = info?.host ?? "";
  probe.geo = info;
  renderGlance();
}

function showNotes(probe) {
  const details = probe.row.querySelector("[data-details]");
  const notes = [...(probe.result?.extra ?? []), ...probe.notes, ...probe.compareNotes];
  details.textContent = notes.join(t("notes.sep"));
  details.hidden = notes.length === 0;
}


function setLatency(element, first, sample = { state: "pending" }) {
  element.hidden = first === undefined;
  if (first === undefined) return;
  const value = element.querySelector("[data-latency-value]");
  const extra = element.querySelector("[data-latency-first]");
  const matched = sample.state === "matched";
  value.textContent = matched ? t("latency.followUp", { ms: sample.ms }) : t("latency.first", { ms: first });
  extra.textContent = matched ? t("latency.first", { ms: first }) : "";
  element.dataset.speed = sample.state === "pending" ? "pending" : speedOf(matched ? sample.ms : first, matched);
  element.title = t("latency.title", { desc: t(`sample.${sample.state}`), ms: first });
}

let finished = 0;
function markFinished() {
  finished += 1;
  progress.style.setProperty("--done", finished / mainRows.length);
  summaryProgress.textContent = t("progress.done", { done: finished, total: mainRows.length });
}

function fallbackNotes(outcome, providers) {
  const notes = [];
  for (let index = 0; index < outcome.index; index += 1) {
    const reason = outcome.failures.get(index)?.message ?? t("note.unfinished");
    notes.push(t("note.item", { host: hostOf(providers[index]), reason }));
  }
  if (notes.length) notes.push(t("note.switched", { host: hostOf(outcome.provider) }));
  // Only worth saying when a domain-based primary fell back to an IP literal.
  if (outcome.provider.literal && !providers[0].literal) notes.push(t("note.literal"));
  if (!outcome.provider.literal && providers[0].literal) notes.push(t("note.domainFallback"));
  return notes;
}

let activeProbes = 0;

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
  activeProbes += 1;
  probe.round = round;
  probe.result = null;
  probe.geo = null;
  probe.provider = null;
  probe.notes = [];
  probe.compareNotes = [];
  showNotes(probe);
  row.dataset.state = "loading";
  renderVerdict();
  card.dataset.busy = "";
  readout.textContent = "";
  geo.hidden = true;
  delete geo.dataset.loading;
  copy.disabled = true;
  setLatency(latency);

  const started = performance.now();
  let backup = 0;
  const tick = () => {
    const s = ((performance.now() - started) / 1000).toFixed(1);
    setStatus(status, backup ? t("status.checkingBackup", { n: backup, total: providers.length - 1, s }) : t("status.checking", { s }), "loading");
  };
  startTicker(tick);
  let measurement;

  try {
    const outcome = await race(probe, (index, provider) => {
      setSource(source, provider);
      backup = index;
      tick();
    });
    stopTicker(tick);
    const subnet = group === "google";

    if (!outcome.result) {
      row.dataset.state = "error";
      readout.textContent = "—";
      if (group === "webrtc") {
        setStatus(status, t("status.unverified"), "error");
      } else if (group === "aws" && probe.family === "IPv6" && outcome.failures.get(0)?.family === "IPv4") {
        setStatus(status, t("status.ipv6Unverified"));
      } else {
        setStatus(status, t(subnet ? "status.failSubnet" : "status.failIp"), "error");
      }
      probe.notes = providers.map((provider, index) => t("note.failed", { host: hostOf(provider), reason: outcome.failures.get(index)?.message ?? t("note.noResponse") }));
      showNotes(probe);
      renderVerdict();
      return false;
    }

    const { result, provider, index } = outcome;
    probe.result = result;
    // Domestic endpoints describe places in Simplified Chinese, so other languages look the address up instead.
    probe.geoFromProbe = provider.geo && getLocale() === "zh-CN" ? hostOf(provider) : "";
    setSource(source, provider);
    probe.provider = provider;
    row.dataset.state = "success";
    row.dataset.fresh = "";
    setTimeout(() => delete row.dataset.fresh, 400);
    readout.textContent = result.ip;
    setStatus(status, t(index ? (subnet ? "status.backupSubnet" : "status.backupIp") : (subnet ? "status.okSubnet" : "status.okIp")), "success");
    copy.disabled = false;
    probe.notes = fallbackNotes(outcome, providers);
    showNotes(probe);
    renderVerdict();
    setLatency(latency, result.latency);
    void showGeo(probe);
    measurement = measureAgain(provider, result, sampling.signal).then((sample) => {
      if (probe.result === result) setLatency(latency, result.latency, sample);
    });
    return true;
  } finally {
    stopTicker(tick);
    if (!card.querySelector('[data-state="loading"]')) delete card.dataset.busy;
    void Promise.resolve(measurement).finally(() => {
      if (probe.sampling === sampling) probe.sampling = null;
      activeProbes -= 1;
      if (activeProbes === 0) document.dispatchEvent(new Event("ip0:measurements-done"));
    });
    onDone();
  }
}

// Google only reveals a subnet, so say which full address from the other columns it covers.
function compareGoogle(probes) {
  for (const google of probes.filter((probe) => probe.group === "google" && probe.result)) {
    const peers = probes.filter((probe) => ["domestic", "overseas"].includes(probe.group) && probe.family === google.family && probe.result);
    const matches = peers.filter((peer) => contains(google.result, peer.result));
    if (matches.length) {
      google.compareNotes = matches.map((peer) => t("google.inSubnet", { group: t(groups[peer.group]) }));
    } else if (peers.length) {
      google.compareNotes = [t("google.notInSubnet", { groups: list(peers.map((peer) => t(groups[peer.group]))) })];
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
  summary.textContent = t("summary.line", { prefix, v4: ipv4.text, v6: ipv6.text });
}

const runningPanels = new Set();
const retryingCards = new Set();
const retryButtons = [];
let currentRound = 0;
let extraRoundRequested = 0;
let webrtcEnabled = false;
let webrtcPending = false;
const visibleExtraRows = () => extraRows.filter(({ group }) => webrtcEnabled || group !== "webrtc");

const panelFor = (card) => card.closest("#extra-panel") ? "extra" : "main";
function panelBusy(panel) {
  return runningPanels.has(panel) || [...retryingCards].some((card) => panelFor(card) === panel);
}

function updateControls() {
  refresh.disabled = panelBusy("main");
  for (const button of retryButtons) {
    const card = button.closest(".card");
    button.disabled = runningPanels.has(panelFor(card)) || retryingCards.has(card) || (card.id === "webrtc" && !webrtcEnabled);
  }
  if (runningPanels.has("main") || [...retryingCards].some((card) => card.closest("#ipv6-panel"))) {
    setStatus(ipv6Count, t("count.checking"), "loading");
  } else {
    const ipv6 = tally(mainRows.filter((probe) => probe.family === "IPv6"));
    setStatus(ipv6Count, t("count.received", { n: ipv6.text }), ipv6.state);
  }
  if (panelBusy("extra") || extraRoundRequested) {
    setStatus(extraCount, t("count.checking"), "loading");
  } else {
    const extra = tally(visibleExtraRows());
    setStatus(extraCount, t("count.received", { n: extra.text }), extra.state);
  }
}

function checkRows(rows, panel, round, onDone = () => {}) {
  const starts = new Map([...early].map(([url, { started }]) => [url, started]));
  const race = createProbeRunner(fetchAddress, hedgeMs, (provider) => {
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
  refresh.textContent = t("refresh.checking");
  finished = 0;
  progress.style.setProperty("--done", 0);
  progress.dataset.state = "running";
  summary.textContent = t("summary.checking");
  summaryProgress.textContent = t("progress.done", { done: 0, total: mainRows.length });
  const started = performance.now();
  try {
    await checkRows(mainRows, "main", round, markFinished);
    updateMainSummary(t("summary.done", { s: ((performance.now() - started) / 1000).toFixed(1) }));
  } finally {
    summaryProgress.textContent = "";
    progress.dataset.state = "done";
    refresh.textContent = t("refresh");
    runningPanels.delete("main");
    updateControls();
  }
}

function startQueuedExtra() {
  if (panelBusy("extra")) return;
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

function runChecks() {
  if (panelBusy("main")) return;
  const round = ++currentRound;
  resetCopy(copyAll, copyReport);
  extraRoundRequested = round;
  void runMainChecks(round);
  startQueuedExtra();
}

// Re-run only the rows inside one card.
async function retryCard(card, button) {
  const panel = panelFor(card);
  if (runningPanels.has(panel) || retryingCards.has(card) || (card.id === "webrtc" && !webrtcEnabled)) return;
  const rows = addressRows.filter((probe) => card.contains(probe.row));
  resetCopy(copyAll, copyReport);
  retryingCards.add(card);
  if (panel === "main") {
    summary.textContent = t("summary.retrying");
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
      updateMainSummary(t("summary.retryDone"));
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
    button.textContent = t("copy.manual");
    copyFeedback.textContent = t("copy.manualHint");
    field.value = text;
    field.hidden = false;
    field.focus();
    field.select();
    return;
  }
  if (button.copyRequest !== request) return;
  button.textContent = t("copy.done");
  copyFeedback.textContent = t("copy.doneHint");
  button.resetTimer = setTimeout(() => (button.textContent = button.dataset.label), 1600);
}

const glanceGroups = ["domestic", "overseas", "google"];
const glanceItems = new Map();

function renderVerdict() {
  const rowsFor = (family) => Object.fromEntries(addressRows
    .filter((probe) => probe.family === family)
    .map((probe) => [probe.group, {
      state: probe.round === currentRound ? probe.row.dataset.state : "idle",
      result: probe.round === currentRound ? probe.result : null,
      literalHost: probe.provider?.literal ? hostOf(probe.provider) : "",
    }]));
  const lines = diagnose(rowsFor("IPv4"), rowsFor("IPv6"));
  if (lines.length !== verdictList.children.length || lines.some(({ tone, text }, index) => {
    const item = verdictList.children[index];
    return item.dataset.tone !== tone || item.textContent !== text;
  })) {
    verdictList.replaceChildren(...lines.map(({ tone, text }) => {
      const item = document.createElement("li");
      item.dataset.tone = tone;
      item.textContent = text;
      return item;
    }));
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
      name.textContent = t(groups[group]);
      const ip = document.createElement("span");
      ip.className = "glance-ip";
      link.append(flag, name, ip);
      glance.append(link);
      glanceItems.set(group, { link, flag, ip });
    }
    const { link, flag, ip } = glanceItems.get(group);
    link.dataset.state = probe.row.dataset.state ?? "loading";
    flag.textContent = probe.geo?.flag ?? "";
    ip.textContent = probe.result?.ip ?? t(probe.row.dataset.state === "error" ? "glance.fail" : "glance.checking");
  }
}

// A plain-text report of every row, for sharing when asking for help.
function reportText() {
  const lines = [t("report.title", { time: new Date().toLocaleString(getLocale(), { hour12: false }) })];
  if (panelBusy("main") || panelBusy("extra")) lines.push(t("report.partial"));
  const sections = [
    ["IPv4", mainRows.filter((probe) => probe.family === "IPv4")],
    ["IPv6", mainRows.filter((probe) => probe.family === "IPv6")],
    [t("report.extra"), extraRows],
  ];
  for (const [title, rows] of sections) {
    lines.push("", t("report.section", { title }));
    for (const probe of rows) {
      const name = `${t(groups[probe.group])}${extraRows.includes(probe) ? ` ${probe.family}` : ""}`;
      if (probe.group === "webrtc" && !webrtcEnabled) {
        lines.push(t("report.line", { name, value: t("report.disabled") }));
        continue;
      }
      if (probe.round !== currentRound) {
        lines.push(t("report.line", { name, value: t("report.waiting") }));
        continue;
      }
      if (!probe.result) {
        const status = probe.row.dataset.state === "loading" ? t("report.checking") : probe.row.querySelector("[data-status]").textContent;
        lines.push(t("report.line", { name, value: status }));
      } else {
        const geo = probe.geo ? ` ${probe.geo.flag ? probe.geo.flag + " " : ""}${probe.geo.text}` : "";
        const latency = ["[data-latency-value]", "[data-latency-first]"]
          .map((selector) => probe.row.querySelector(selector).textContent).filter(Boolean).join(t("list.sep"));
        lines.push(t("report.line", { name, value: t("report.detail", { ip: probe.result.ip, geo, source: [hostOf(probe.provider), latency].filter(Boolean).join(t("list.sep")) }) }));
      }
      const notes = probe.row.querySelector("[data-details]").textContent;
      if (notes) lines.push(`  ${notes}`);
    }
  }
  const verdict = [...verdictList.children].map((item) => `· ${item.textContent}`);
  if (verdict.length) lines.push("", t("report.section", { title: t("report.diagnosis") }), ...verdict);
  lines.push("", location.origin + "/");
  return lines.join("\n");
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
  button.title = t("retry.title");
  button.setAttribute("aria-label", t("retry.label", { title: `${heading.textContent}${card.closest("#ipv6-panel") ? " IPv6" : ""}` }));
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
  button.setAttribute("aria-label", t("copy.label", { group: t(groups[group]), family }));
  const readout = row.querySelector("[data-ip]");
  const field = row.querySelector(".copy-address");
  field.setAttribute("aria-label", t("copy.fieldLabel", { group: t(groups[group]), family }));
  button.addEventListener("click", () => {
    void copyText(button, readout.textContent, field);
  });
  card.querySelector("[data-slot]").append(row);
  addRetryButton(card);
  return { row, group, family, providers };
}

const addressRows = Object.entries(probes).flatMap(([group, families]) =>
  Object.entries(families).map(([family, providers]) => addAddressRow(group, family, providers)),
);
const mainRows = addressRows.filter((probe) => !extraGroups.includes(probe.group));
const extraRows = addressRows.filter((probe) => extraGroups.includes(probe.group));

renderVerdict();
glance.hidden = false;
copyAll.addEventListener("click", () => {
  void copyText(copyAll, reportText(), copyReport);
});
clearLegacyGeoStorage();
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
if (needsFlagFont()) document.documentElement.classList.add("flag-font");

enableWebrtc.addEventListener("click", () => {
  webrtcEnabled = true;
  enableWebrtc.hidden = true;
  webrtcPending = true;
  startQueuedExtra();
}, { once: true });
refresh.addEventListener("click", runChecks);
runChecks();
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
