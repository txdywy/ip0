import { retryableModule } from "./lib.7a0e5ef708.js";

// The engines are loaded lazily, only after a visitor starts a test.
const cards = [...document.querySelectorAll("[data-speed-engine]")];
let active;

const speedNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const enginePhases = {
  cloudflare: ["latency", "download", "upload"],
  ndt7: ["connect", "download", "upload"],
};
const phaseLabels = {
  latency: "正在测空载延迟",
  connect: "正在选择 M-Lab 节点",
  download: "正在测下载",
  upload: "正在测上传",
};
const ndtPhases = new Map([
  ["正在选择 M-Lab 节点…", "connect"],
  ["正在测试下载…", "download"],
  ["正在测试上传…", "upload"],
]);
const waitCopy = {
  preparing: "测速还在准备。你可以继续等，也可以随时停止。",
  connect: "选点可能需要一点时间。你可以继续等，也可以停止。",
  latency: "延迟还在采样。你可以继续等，也可以停止。",
  download: "下载阶段仍在采样，进度会在下一批样本开始时更新。",
  upload: "上传阶段仍在采样，结束后会显示本次结果。",
};
const waitDelayMs = 6500;
const traceLength = 14;
const traceToneCount = 24;
const reduceSampleMotion = matchMedia("(prefers-reduced-motion: reduce)");
const ndtNominalSeconds = 10;
const signalLabels = {
  idle: "信号轨迹",
  waiting: "等待样本",
  live: "实时采样",
  success: "本次采样",
  partial: "已取得样本",
  error: "未完成",
  stopped: "已停止",
};
const badges = {
  running: ["测速中", "speed-running"],
  success: ["已完成", "success"],
  partial: ["部分完成", "partial"],
  error: ["未完成", "error"],
  stopped: ["已停止", ""],
};

function setSpeedState(card, state) {
  const badge = card.querySelector("[data-speed-badge]");
  if (!badge) return;
  card.dataset.speedState = state;
  badge.textContent = badges[state][0];
  badge.dataset.state = badges[state][1];
}

function setProgress(card, value, label) {
  const bar = card.querySelector("[data-speed-progress]");
  if (!bar) return;
  if (value !== undefined) {
    bar.style.setProperty("--speed-scale", value / 100);
    bar.setAttribute("aria-valuenow", value);
  }
  if (label) bar.setAttribute("aria-valuetext", label);
}

function setPhase(card, step, done = false) {
  const phases = enginePhases[card.dataset.speedEngine];
  const index = phases.indexOf(step);
  for (const item of card.querySelectorAll("[data-speed-step]")) {
    const phase = phases.indexOf(item.dataset.speedStep);
    if (phase === index && !done) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
    item.toggleAttribute("data-passed", done || phase < index);
  }
}

function setStatus(card, message) {
  const status = card.querySelector("[data-speed-status]");
  if (status.textContent !== message) status.textContent = message;
}

function setWait(run, message = "") {
  const wait = run.card.querySelector("[data-speed-wait]");
  if (wait.textContent !== message) wait.textContent = message;
}

function setSignal(card, mode) {
  card.dataset.speedFeed = mode;
  const label = card.querySelector("[data-speed-signal-label]");
  if (label.textContent !== signalLabels[mode]) label.textContent = signalLabels[mode];
}

function setSampleTone(element, sampleNumber) {
  const tone = sampleNumber % traceToneCount;
  const phase = 2 * Math.PI * tone / traceToneCount;
  // A closed teal–blue curve stays gentle even at wraparound. Lightness drifts
  // out of phase so revisiting a hue does not repeat the same color.
  element.dataset.tone = tone;
  element.style.setProperty("--sample-hue", (211 + 35 * Math.sin(phase)).toFixed(1));
  element.style.setProperty("--sample-light", `${(6 * Math.cos(phase)).toFixed(1)}%`);
}

function placeSampleBubble(bubble, index, height) {
  const center = (index + 0.5) / traceLength;
  // Match the bar's center, including the fixed 2px grid gaps.
  bubble.style.setProperty("--sample-x", `calc(${center * 100}% + ${center * 2 - 1}px)`);
  bubble.style.setProperty("--sample-y", `${height * 100}%`);
}

function paintSampleBubble(trace, run, ceiling) {
  const existing = trace.querySelector(".speed-sample-burst");
  if (!run.samples.length) {
    existing?.remove();
    return;
  }
  const first = run.sampleCount - run.samples.length;
  const height = (sample) => 0.13 + 0.82 * Math.sqrt(sample / ceiling);
  if (existing && !reduceSampleMotion.matches) {
    const index = Number(existing.dataset.sampleNumber) - first;
    // Let the representative sample fully disperse before replacing it. If
    // its bar shifts left in the bounded history, keep the animation attached.
    if (index >= 0) {
      placeSampleBubble(existing, index, height(run.samples[index]));
      return;
    }
  }
  existing?.remove();
  const index = run.samples.length - 1;
  const sample = run.samples[index];
  const sampleNumber = run.sampleCount - 1;
  const bubble = document.createElement("span");
  bubble.className = "speed-sample-burst";
  setSampleTone(bubble, sampleNumber);
  bubble.dataset.sampleNumber = sampleNumber;
  placeSampleBubble(bubble, index, height(sample));
  const value = document.createElement("span");
  value.className = "speed-sample-bubble";
  value.textContent = sample < 0.1 || sample >= 10000 ? sample.toPrecision(2) : speedNumber.format(sample);
  const unit = document.createElement("small");
  unit.textContent = run.phase === "latency" ? "ms" : "Mbps";
  value.append(" ", unit);
  value.addEventListener("animationend", () => {
    if (!bubble.isConnected) return;
    bubble.remove();
    if (active === run && run.sampleCount - 1 > sampleNumber) {
      // The latest valid sample represents the intervening updates.
      paintSampleBubble(trace, run, Math.max(1, ...run.samples));
    }
  }, { once: true });
  bubble.append(value);
  trace.append(bubble);
}

function paintTrace(run) {
  const trace = run.card.querySelector("[data-speed-trace]");
  // Create the small fixed row once; empty cells never impersonate samples.
  if (!trace.firstElementChild) {
    trace.append(...Array.from({ length: traceLength }, () => document.createElement("b")));
  }
  const activeLength = run.samples.length;
  const ceiling = Math.max(1, ...run.samples);
  for (const [i, bar] of [...trace.querySelectorAll("b")].entries()) {
    const sample = run.samples[i];
    bar.toggleAttribute("data-sample", sample !== undefined);
    bar.toggleAttribute("data-latest", i === activeLength - 1);
    if (sample === undefined) {
      bar.removeAttribute("data-tone");
      bar.style.removeProperty("--sample-hue");
      bar.style.removeProperty("--sample-light");
      bar.style.removeProperty("--speed-sample");
      continue;
    }
    // Keep a sample's tone stable when the bounded history scrolls.
    setSampleTone(bar, run.sampleCount - activeLength + i);
    const height = 0.13 + 0.82 * Math.sqrt(sample / ceiling);
    bar.style.setProperty("--speed-sample", height.toFixed(3));
  }
  paintSampleBubble(trace, run, ceiling);
}

reduceSampleMotion.addEventListener?.("change", () => {
  if (!active) return;
  active.card.querySelector(".speed-sample-burst")?.remove();
  paintTrace(active);
});

function setWaitTimer(run) {
  clearTimeout(run.waitTimer);
  setWait(run);
  const phase = run.phase;
  run.waitTimer = setTimeout(() => {
    if (active === run && run.phase === phase) setWait(run, waitCopy[phase]);
  }, waitDelayMs);
}

function appendSamples(run, incoming) {
  if (active !== run) return;
  const usable = incoming.filter((value) => Number.isFinite(value) && value > 0);
  if (!usable.length) return;
  run.sampleCount += usable.length;
  run.samples = [...run.samples, ...usable].slice(-traceLength);
  paintTrace(run);
  setSignal(run.card, "live");
  setWaitTimer(run);
}

function setRunPhase(run, phase, within = 0) {
  if (active !== run) return;
  const { card } = run;
  const phases = enginePhases[card.dataset.speedEngine];
  const index = phases.indexOf(phase);
  if (index >= 0) {
    const pct = Math.min(99, Math.round(100 * (index + within) / phases.length));
    if (pct >= run.progress) {
      run.progress = pct;
      setProgress(card, pct, `第 ${index + 1} 阶段，共 ${phases.length} 阶段：${phaseLabels[phase]}`);
    }
  }
  if (run.phase === phase) return;
  run.phase = phase;
  run.samples = [];
  paintTrace(run);
  setSignal(card, "waiting");
  setPhase(card, phase);
  setStatus(card, index >= 0 ? phaseLabels[phase] + "…" : "正在准备测速…");
  setWaitTimer(run);
}

function updateButtons() {
  for (const card of cards) {
    const start = card.querySelector("[data-speed-start]");
    const stop = card.querySelector("[data-speed-stop]");
    start.disabled = !!active;
    stop.hidden = active?.card !== card;
  }
  document.dispatchEvent(new CustomEvent("ip0:speed", { detail: !!active }));
}

function end(run, message, state = "error") {
  if (active !== run) return;
  const { card } = run;
  const restoreFocus = document.activeElement === card.querySelector("[data-speed-stop]");
  active = null;
  clearTimeout(run.waitTimer);
  setWait(run);
  run.stop();
  setSpeedState(card, state);
  setSignal(card, state);
  setProgress(card, state === "success" ? 100 : undefined, message);
  if (state === "success") setPhase(card, null, true);
  else card.querySelector("[aria-current=step]")?.removeAttribute("aria-current");
  if (state === "stopped" || state === "error") {
    run.samples = [];
    paintTrace(run);
    for (const output of card.querySelectorAll("[data-speed-value]")) output.textContent = "—";
    // The estimate note describes a value that is no longer shown.
    const uploadNote = card.querySelector("[data-speed-upload-note]");
    if (uploadNote) uploadNote.hidden = true;
  }
  setStatus(card, message);
  updateButtons();
  if (restoreFocus && card.open) card.querySelector("[data-speed-start]").focus({ preventScroll: true });
}

// Cloudflare only measures latency under load when a transfer lasts at least 250 ms; above
// roughly 300 Mbps even its largest payload is faster than that. Those two fields are
// reported when available but do not decide whether the run completed.
const optionalMetrics = new Set(["downLoadedLatency", "upLoadedLatency"]);

function renderMetrics(card, metrics, final = false) {
  let count = 0;
  let required = 0;
  let requiredTotal = 0;
  const outputs = [...card.querySelectorAll("[data-speed-value]")];
  for (const output of outputs) {
    const key = output.dataset.speedValue;
    const value = metrics[key];
    // Some SDK getters report zero before they have a usable sample.
    // Keep the placeholder instead of suggesting the line has no throughput.
    if (Number.isFinite(value) && (value > 0 || (value === 0 && key === "jitter"))) {
      const next = speedNumber.format(value);
      if (output.textContent !== next) output.textContent = next;
      count++;
      if (!optionalMetrics.has(key)) required++;
    } else if (final) output.textContent = "—";
    if (!optionalMetrics.has(key)) requiredTotal++;
  }
  return { count, total: outputs.length, required, requiredTotal };
}

const shownValues = (card) => [...card.querySelectorAll("[data-speed-value]")].some((output) => output.textContent !== "—");

function show(run, metrics, partial = false, partialMessage = "测试结束，部分指标未取得。", shortTransfers = false) {
  if (active !== run) return;
  const { count, total, required, requiredTotal } = renderMetrics(run.card, metrics, true);
  if (!count) end(run, "未取得结果，请检查网络后重试。");
  else if (partial || required !== requiredTotal) end(run, partialMessage, "partial");
  else if (count !== total) end(run, shortTransfers
    ? "测试完成。线路较快，传输太短，未测到负载下延迟。"
    : "测试完成，未取得全部负载延迟数据。", "success");
  else end(run, "测试完成", "success");
}

function cloudflareMetrics(results) {
  const result = results.getSummary();
  return { ...result, download: result.download / 1e6, upload: result.upload / 1e6 };
}

function cloudflarePoints(results, type) {
  if (type === "latency") return results.getUnloadedLatencyPoints?.() ?? [];
  const list = type === "download" ? results.getDownloadBandwidthPoints?.() : results.getUploadBandwidthPoints?.();
  // The summary ignores requests shorter than 10 ms (bandwidthMinRequestDuration); so does the trace,
  // otherwise a cached or tiny response draws an absurd peak.
  return (list ?? []).filter(({ duration }) => !(duration < 10)).map(({ bps }) => bps / 1e6);
}

// esbuild lowered the bundle's syntax but cannot add missing built-ins. It calls Object.hasOwn
// (Chrome 93, Safari 15.4, Firefox 92) when a direction finishes; without it the upload never
// starts. It also reads nextHopProtocol from resource timing to estimate handshakes; an empty
// value makes it skip that estimate.
function prepareCloudflareRuntime() {
  Object.hasOwn ??= (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const timing = globalThis.PerformanceResourceTiming?.prototype;
  if (timing && !("nextHopProtocol" in timing)) Object.defineProperty(timing, "nextHopProtocol", { configurable: true, get: () => "" });
}

// The SDK is loaded after the start click. Its own test watchdog starts later,
// so preparation needs a separate deadline.
const loadCloudflare = retryableModule(async (suffix) => (await import("../vendor/cloudflare-speedtest-1.17.0/speedtest.js" + suffix)).default);

async function cloudflare(run) {
  prepareCloudflareRuntime();
  const SpeedTest = await loadCloudflare();
  if (active !== run) return;
  // 60.4 MB maximum configured payload (excluding protocol overhead).
  const measurements = [{ type: "latency", numPackets: 8 }];
  for (const type of ["download", "upload"]) {
    for (const bytes of [100000, 1000000, 4000000, 10000000]) measurements.push({ type, bytes, count: 2 });
  }
  const engine = new SpeedTest({
    autoStart: false,
    measurements,
    abortRequestDuration: 6000,
    abortTestDuration: 32000,
    logAimApiUrl: null,
    logMeasurementApiUrl: null,
  });
  let frame;
  let lastPaint = -Infinity;
  let phaseConfig;
  let handled = 0;
  const render = (results) => {
    if (!phaseConfig || active !== run) return;
    renderMetrics(run.card, cloudflareMetrics(results));
    const { type, round, groupSize, initial, expected } = phaseConfig;
    const points = cloudflarePoints(results, type);
    if (points.length > handled) {
      appendSamples(run, points.slice(handled));
      handled = points.length;
    }
    const batchFraction = Math.min(.97, Math.max(0, (points.length - initial) / expected));
    setRunPhase(run, type, (round + batchFraction) / groupSize);
  };
  run.stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    engine.pause();
  };
  engine.onPhaseChange = ({ measurementId, measurement }) => {
    const type = measurement.type;
    const groupSize = measurements.filter((m) => m.type === type).length;
    if (!groupSize || active !== run) return;
    const first = measurements.findIndex((m) => m.type === type);
    const changedType = phaseConfig?.type !== type;
    const initial = cloudflarePoints(engine.results, type).length;
    const round = Math.max(0, measurementId - first);
    phaseConfig = { type, groupSize, round, initial, expected: measurement.numPackets || measurement.count || (type === "latency" ? 8 : 2) };
    if (changedType) handled = 0;
    setRunPhase(run, type, round / groupSize);
  };
  engine.onResultsChange = () => {
    const now = performance.now();
    if (active !== run || frame !== undefined || now - lastPaint < 300) return;
    lastPaint = now;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      render(engine.results);
    });
  };
  // Individual HTTP failures reach onError without setting raw.error.
  let failedRequests = 0;
  engine.onError = () => { if (active === run) failedRequests++; };
  engine.onFinish = (results) => {
    if (active !== run) return;
    render(results);
    const error = results.raw?.error;
    const note = error?.includes("abortTestDuration") ? "已到测试时限，显示已完成的样本。" :
      error ? "测试提前结束，显示已完成的样本。" :
      failedRequests ? "部分请求失败，显示已取得的样本。" : undefined;
    const points = [...(results.getDownloadBandwidthPoints?.() ?? []), ...(results.getUploadBandwidthPoints?.() ?? [])];
    const short = points.length > 0 && points.every(({ duration }) => duration > 0 && duration < 250);
    show(run, cloudflareMetrics(results), !!error || failedRequests > 0, note, short);
  };
  engine.play();
}

function ndt7(run) {
  const worker = new Worker(new URL("../vendor/ndt7-0.1.5/ip0-worker-v7.js", import.meta.url));
  const uploadNote = run.card.querySelector("[data-speed-upload-note]");
  let uploadServerMbps;
  const preserveServerUpload = () => {
    if (uploadServerMbps === undefined) return;
    renderMetrics(run.card, { upload: uploadServerMbps });
    uploadNote.hidden = true;
  };
  // Each direction may take 10 s to connect plus ndt7's 12 s watchdog, after locating a server.
  // At the limit keep whatever was already measured instead of wiping it.
  const timer = setTimeout(() => {
    preserveServerUpload();
    if (shownValues(run.card)) end(run, "已到测试时限，显示已取得的结果。", "partial");
    else end(run, "测试超时，请重试。");
  }, 55000);
  run.stop = () => { clearTimeout(timer); worker.terminate(); };
  worker.onmessage = ({ data }) => {
    if (active !== run) return;
    if (data.done && data.unsupported) {
      end(run, "当前浏览器无法运行 M-Lab 测速（需要 Safari 15.5 或更新版本）。请升级，或改用 Chrome、Edge、Firefox。");
    } else if (data.done) {
      uploadNote.hidden = data.uploadSource !== "client";
      // A partial run with both values means a direction dropped and kept its last reading.
      const complete = ["download", "upload"].every((key) => Number.isFinite(data.metrics?.[key]) && data.metrics[key] > 0);
      show(run, data.metrics, data.partial, data.timedOut ? "传输超时，显示最后取得的读数。" : complete ? "测试中途有连接断开，显示的是断开前的读数。" : undefined);
    } else if (Number.isFinite(data.uploadServerMbps) && data.uploadServerMbps > 0) {
      uploadServerMbps = data.uploadServerMbps;
    } else if (ndtPhases.has(data.status)) setRunPhase(run, ndtPhases.get(data.status));
    else if (data.sample?.direction === run.phase) {
      const { direction, mbps, elapsed } = data.sample;
      if (!Number.isFinite(mbps) || mbps <= 0 || !Number.isFinite(elapsed) || elapsed <= 0) return;
      // The client sample clock covers the protocol's nominal ten-second transfer.
      // Cap the phase until the worker actually completes or advances.
      setRunPhase(run, direction, Math.min(.94, elapsed / ndtNominalSeconds));
      appendSamples(run, [mbps]);
      if (direction === "upload") uploadNote.hidden = false;
      renderMetrics(run.card, { [direction]: mbps });
    }
  };
  worker.onerror = () => {
    preserveServerUpload();
    if (shownValues(run.card)) end(run, "测试提前结束，显示已取得的结果。", "partial");
    else end(run, "M-Lab 测速未能开始，请重试。");
  };
  worker.postMessage(null);
}

// Exit checks still in flight would share the line with the test and distort both. They normally
// finish within seconds; don't hold the test back for a blocked endpoint's full timeout.
const probeWaitMs = 4000;
async function probesSettled(run) {
  if (window.ip0MeasurementsDone !== false) return true;
  setStatus(run.card, "先等出口检测结束，以免互相影响…");
  await new Promise((resolve) => {
    const timer = setTimeout(done, probeWaitMs);
    function done() {
      clearTimeout(timer);
      document.removeEventListener("ip0:measurements-done", done);
      resolve();
    }
    document.addEventListener("ip0:measurements-done", done);
    run.stop = done;
  });
  if (active !== run) return false;
  run.stop = () => {};
  setStatus(run.card, "正在准备测速…");
  return true;
}

async function start(card) {
  if (!card.open || active) return;
  if (card.dataset.speedEngine === "ndt7") {
    card.querySelector("[data-speed-upload-note]").hidden = true;
  }
  const run = active = { card, stop: () => {}, progress: 0, samples: [], sampleCount: 0 };
  const hadFocus = document.activeElement === card.querySelector("[data-speed-start]");
  updateButtons();
  // Disabling the focused start button would drop keyboard focus to <body>.
  if (hadFocus) card.querySelector("[data-speed-stop]").focus({ preventScroll: true });
  for (const output of card.querySelectorAll("[data-speed-value]")) output.textContent = "—";
  setSpeedState(card, "running");
  setProgress(card, 0, "正在准备测速");
  setRunPhase(run, "preparing");
  try {
    if (!await probesSettled(run)) return;
    if (card.dataset.speedEngine === "cloudflare") await cloudflare(run);
    else ndt7(run);
  } catch (error) {
    end(run, error?.name === "TimeoutError"
      ? "测速引擎加载超时，点击开始可重试。"
      : "测速无法启动。请检查连接或更换浏览器后重试。");
  }
}

// Evaluating a timed-out import later must not bind handlers or start traffic.
let initialized = false;
export function initSpeed() {
  if (initialized) return;
  initialized = true;
  for (const card of cards) {
    card.querySelector("[data-speed-start]").addEventListener("click", (event) => {
      // NDT7 publishes test data; do not treat synthetic clicks as consent.
      if (card.dataset.speedEngine !== "ndt7" || event.isTrusted) start(card);
    });
    const stop = card.querySelector("[data-speed-stop]");
    stop.addEventListener("click", () => {
      if (active?.card === card) end(active, "已停止", "stopped");
    });
    card.addEventListener("toggle", () => {
      if (!card.open && active?.card === card) end(active, "已关闭并停止", "stopped");
    });
  }
  window.addEventListener("pagehide", () => { if (active) end(active, "已停止", "stopped"); });
  // Phones suspend a hidden page, which would stretch the measured transfer times and report a
  // falsely slow line as complete; stop instead and let the person start again.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && active) end(active, "页面切到了后台，测速已停止。回到页面后可重新开始。", "stopped");
  });
  updateButtons();
}
