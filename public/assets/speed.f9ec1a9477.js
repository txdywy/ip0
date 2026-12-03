// Only imported measurement engines and embedded providers may contact their servers,
// and only after the corresponding button is pressed.
const ooklaTemplate = document.querySelector("#ookla-speed-card");
const ooklaUrl = ooklaTemplate?.dataset.speedUrl;
if (ooklaUrl) {
  try {
    const url = new URL(ooklaUrl);
    if (url.protocol === "https:" && /^[a-z0-9-]+\.speedtestcustom\.com$/.test(url.hostname) &&
        url.hostname !== "account.speedtestcustom.com" && !url.port && !url.username && !url.password) {
      const card = ooklaTemplate.content.firstElementChild.cloneNode(true);
      card.dataset.speedUrl = url.href;
      ooklaTemplate.before(card);
    }
  } catch { /* A deployment without a valid Ookla URL keeps the card hidden. */ }
}

const cards = [...document.querySelectorAll("[data-speed-engine]")];
let active;

const speedNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const phases = ["latency", "download", "upload"];
const phaseLabels = {
  latency: "正在测量空载延迟…",
  download: "正在测量下载和下载中的延迟…",
  upload: "正在测量上传和上传中的延迟…",
};
const badges = {
  running: ["测速中", "loading"],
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
    bar.style.setProperty("--speed-progress", value + "%");
    bar.setAttribute("aria-valuenow", value);
  }
  if (label) bar.setAttribute("aria-valuetext", label);
}

function setPhase(card, step, done = false) {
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
    if (Number.isFinite(value) && value >= 0) {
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
  run.stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    engine.pause();
  };
  engine.onPhaseChange = ({ measurementId, measurement }) => {
    if (active !== run || !phaseLabels[measurement.type]) return;
    const label = phaseLabels[measurement.type];
    setPhase(run.card, measurement.type);
    setStatus(run.card, label);
    setProgress(run.card, Math.round(100 * measurementId / measurements.length), label);
  };
  engine.onResultsChange = () => {
    if (active !== run || frame !== undefined) return;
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
  setStatus(run.card, "正在测试到 Cloudflare 的连接…");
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
    } else setStatus(run.card, data.status);
  };
  worker.onerror = () => end(run, "M-Lab 测速未能开始，请重试。");
  worker.postMessage(null);
}

function widget(run) {
  const url = new URL(run.card.dataset.speedUrl);
  if (url.protocol !== "https:" || url.origin === location.origin || url.username || url.password) {
    throw new Error("Invalid speed-test frame origin");
  }
  const frame = document.createElement("iframe");
  frame.className = "speed-frame";
  frame.title = run.card.querySelector("summary strong").textContent;
  frame.referrerPolicy = "no-referrer";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.src = url.href;
  run.stop = () => frame.remove();
  run.card.querySelector("[data-speed-frame]").append(frame);
  setStatus(run.card, "请在测速框内点开始。页面空白时，可使用官方入口。");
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
  setPhase(card, null);
  setProgress(card, 0, "正在准备测速");
  setStatus(card, "正在准备测速…");
  try {
    if (card.dataset.speedEngine === "cloudflare") await cloudflare(run);
    else if (card.dataset.speedEngine === "ndt7") ndt7(run);
    else widget(run);
  } catch {
    end(run, "测速无法启动。请检查连接或更换浏览器后重试。");
  }
}

for (const card of cards) {
  card.querySelector("[data-speed-start]").addEventListener("click", () => start(card));
  const stop = card.querySelector("[data-speed-stop]");
  stop.addEventListener("click", () => {
    if (active?.card === card) end(active, "已停止", "stopped");
    if (!card.querySelector("[data-speed-start]").disabled) card.querySelector("[data-speed-start]").focus();
  });
  card.addEventListener("toggle", () => {
    if (!card.open && active?.card === card) end(active, "已关闭并停止", "stopped");
  });
}
window.addEventListener("pagehide", () => { if (active) end(active, "已停止", "stopped"); });
updateButtons();
