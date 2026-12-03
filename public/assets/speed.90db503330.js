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

function setRunPhase(run, phase, within = 0) {
  if (active !== run) return;
  const { card } = run;
  const phases = enginePhases[card.dataset.speedEngine];
  const index = phases.indexOf(phase);
  if (index >= 0) {
    const pct = Math.round(100 * (index + within) / phases.length);
    const label = phaseLabels[phase];
    setProgress(card, pct, `第 ${index + 1} 阶段，共 ${phases.length} 阶段：${label}`);
  }
  if (run.phase === phase) return;
  run.phase = phase;
  setPhase(card, phase);
  setStatus(card, index >= 0 ? phaseLabels[phase] + "…" : "正在准备测速…");
  clearTimeout(run.waitTimer);
  setWait(run);
  run.waitTimer = setTimeout(() => {
    if (active === run && run.phase === phase) setWait(run, waitCopy[phase]);
  }, waitDelayMs);
}

function updateButtons() {
  for (const card of cards) {
    const start = card.querySelector("[data-speed-start]");
    const stop = card.querySelector("[data-speed-stop]");
    start.disabled = !!active;
    stop.hidden = active?.card !== card;
  }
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
  setProgress(card, state === "success" ? 100 : undefined, message);
  if (state === "success") setPhase(card, null, true);
  else card.querySelector("[aria-current=step]")?.removeAttribute("aria-current");
  if (state === "stopped") {
    for (const output of card.querySelectorAll("[data-speed-value]")) output.textContent = "—";
  }
  setStatus(card, message);
  updateButtons();
  if (restoreFocus && card.open) card.querySelector("[data-speed-start]").focus({ preventScroll: true });
}

function renderMetrics(card, metrics) {
  let count = 0;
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
    }
  }
  return { count, total: outputs.length };
}

function show(run, metrics, partial = false, partialMessage = "测试结束，部分指标未取得。") {
  if (active !== run) return;
  const { count, total } = renderMetrics(run.card, metrics);
  if (!count) end(run, "未取得结果，请检查网络后重试。");
  else if (partial || count !== total) end(run, partialMessage, "partial");
  else end(run, "测试完成", "success");
}

function cloudflareMetrics(results) {
  const result = results.getSummary();
  return { ...result, download: result.download / 1e6, upload: result.upload / 1e6 };
}

async function cloudflare(run) {
  const { default: SpeedTest } = await import("../vendor/cloudflare-speedtest-1.17.0/speedtest.js");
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
  run.stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    engine.pause();
  };
  engine.onPhaseChange = ({ measurementId, measurement }) => {
    const type = measurement.type;
    const groupSize = measurements.filter((m) => m.type === type).length;
    if (!groupSize) return;
    const first = measurements.findIndex((m) => m.type === type);
    setRunPhase(run, type, Math.min(1, Math.max(0, (measurementId - first) / groupSize)));
  };
  engine.onResultsChange = () => {
    const now = performance.now();
    if (active !== run || frame !== undefined || now - lastPaint < 375) return;
    lastPaint = now;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (active === run) renderMetrics(run.card, cloudflareMetrics(engine.results));
    });
  };
  engine.onFinish = (results) => {
    if (active !== run) return;
    const error = results.raw?.error;
    const note = error?.includes("abortTestDuration") ? "已到测试时限，显示已完成的样本。" :
      error ? "测试提前结束，显示已完成的样本。" : undefined;
    show(run, cloudflareMetrics(results), !!error, note);
  };
  engine.play();
}

function ndt7(run) {
  const worker = new Worker(new URL("../vendor/ndt7-0.1.5/ip0-worker-v2.js", import.meta.url));
  const timer = setTimeout(() => end(run, "测试超时，请重试。"), 42000);
  run.stop = () => { clearTimeout(timer); worker.terminate(); };
  worker.onmessage = ({ data }) => {
    if (active !== run) return;
    if (data.done) {
      run.card.querySelector("[data-speed-upload-note]").hidden = data.uploadSource !== "client";
      show(run, data.metrics, data.partial);
    } else if (ndtPhases.has(data.status)) setRunPhase(run, ndtPhases.get(data.status));
  };
  worker.onerror = () => end(run, "M-Lab 测速未能开始，请重试。");
  worker.postMessage(null);
}

async function start(card) {
  if (!card.open || active) return;
  if (card.dataset.speedEngine === "ndt7") {
    const consent = card.querySelector("[data-speed-consent]");
    if (!consent.checked) {
      setStatus(card, "请先确认已阅读并同意 M-Lab 的数据说明。");
      consent.focus();
      return;
    }
    consent.checked = false;
    card.querySelector("[data-speed-upload-note]").hidden = true;
  }
  const run = active = { card, stop: () => {} };
  updateButtons();
  for (const output of card.querySelectorAll("[data-speed-value]")) output.textContent = "—";
  setSpeedState(card, "running");
  setProgress(card, 0, "正在准备测速");
  setRunPhase(run, "preparing");
  try {
    if (card.dataset.speedEngine === "cloudflare") await cloudflare(run);
    else ndt7(run);
  } catch {
    end(run, "测速无法启动。请检查连接或更换浏览器后重试。");
  }
}

for (const card of cards) {
  card.querySelector("[data-speed-start]").addEventListener("click", () => start(card));
  const stop = card.querySelector("[data-speed-stop]");
  stop.addEventListener("click", () => {
    if (active?.card === card) end(active, "已停止", "stopped");
  });
  card.addEventListener("toggle", () => {
    if (!card.open && active?.card === card) end(active, "已关闭并停止", "stopped");
  });
}
window.addEventListener("pagehide", () => { if (active) end(active, "已停止", "stopped"); });
updateButtons();
