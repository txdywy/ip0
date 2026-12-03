// Only imported measurement engines and embedded providers may contact their servers,
// and only after the corresponding button is pressed.
const cards = [...document.querySelectorAll("[data-speed-engine]")];
let active;

function setStatus(card, message) {
  card.querySelector("[data-speed-status]").textContent = message;
}

function updateButtons() {
  for (const card of cards) {
    const start = card.querySelector("[data-speed-start]");
    const stop = card.querySelector("[data-speed-stop]");
    start.disabled = !!active || (card.dataset.speedEngine === "librespeed" && !card.dataset.speedUrl);
    stop.hidden = active?.card !== card;
  }
}

function end(run, message) {
  if (active !== run) return;
  active = null;
  run.stop();
  setStatus(run.card, message);
  updateButtons();
}

function show(run, metrics, partial = false) {
  if (active !== run) return;
  let count = 0;
  const outputs = [...run.card.querySelectorAll("[data-speed-value]")];
  for (const output of outputs) {
    const key = output.dataset.speedValue;
    const value = metrics[key];
    if (Number.isFinite(value) && value >= 0) {
      output.textContent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(value);
      count++;
    }
  }
  end(run, !count ? "未取得结果，请检查网络后重试。" :
    partial || count !== outputs.length ? "测试结束，部分指标未取得。" : "测试完成");
}

async function cloudflare(run) {
  const { default: SpeedTest } = await import("../vendor/cloudflare-speedtest-1.17.0/speedtest.js");
  if (active !== run) return;
  // 60.4 MB maximum configured payload (excluding protocol overhead).
  const measurements = [{ type: "latency", numPackets: 8 }];
  for (const bytes of [100000, 1000000, 4000000, 10000000]) {
    for (const type of ["download", "upload"]) measurements.push({ type, bytes, count: 2 });
  }
  const engine = new SpeedTest({
    autoStart: false,
    measurements,
    abortRequestDuration: 6000,
    abortTestDuration: 32000,
    logAimApiUrl: null,
    logMeasurementApiUrl: null,
  });
  run.stop = () => engine.pause();
  let partial = false;
  engine.onError = () => { partial = true; };
  engine.onFinish = (results) => {
    const result = results.getSummary();
    show(run, { ...result, download: result.download / 1e6, upload: result.upload / 1e6 }, partial);
  };
  setStatus(run.card, "正在测试到 Cloudflare 的连接…");
  engine.play();
}

function ndt7(run) {
  const worker = new Worker(new URL("../vendor/ndt7-0.1.5/ip0-worker.js", import.meta.url));
  const timer = setTimeout(() => end(run, "测试超时，请重试。"), 42000);
  run.stop = () => { clearTimeout(timer); worker.terminate(); };
  worker.onmessage = ({ data }) => {
    if (active !== run) return;
    if (data.done) show(run, data.metrics, data.partial);
    else setStatus(run.card, data.status);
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
  }
  if (card.dataset.speedEngine === "librespeed" && !card.dataset.speedUrl) return;
  const run = active = { card, stop: () => {} };
  updateButtons();
  for (const output of card.querySelectorAll("[data-speed-value]")) output.textContent = "—";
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
    if (active?.card === card) end(active, "已停止");
    if (!card.querySelector("[data-speed-start]").disabled) card.querySelector("[data-speed-start]").focus();
  });
  card.addEventListener("toggle", () => {
    if (!card.open && active?.card === card) end(active, "已关闭并停止");
  });
}
window.addEventListener("pagehide", () => { if (active) end(active, "已停止"); });
updateButtons();
