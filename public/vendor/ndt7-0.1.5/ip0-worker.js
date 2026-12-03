// Keep third-party WebSocket workers within a terminable, opt-in test.
const module = { exports: {} };
importScripts("./ndt7.js");

self.onmessage = async () => {
  self.onmessage = null;
  const metrics = {};
  let hadError = false;
  const postStatus = (status) => self.postMessage({ status });
  const record = (key) => ({ LastClientMeasurement, LastServerMeasurement }) => {
    // Upload client measurements count queued bytes, not necessarily received bytes.
    const app = LastServerMeasurement?.AppInfo;
    const value = key === "upload"
      ? app?.ElapsedTime > 0 ? app.NumBytes * 8 / app.ElapsedTime : undefined
      : LastClientMeasurement?.MeanClientMbps;
    if (Number.isFinite(value) && value > 0) metrics[key] = value;
  };
  try {
    const code = await module.exports.test({
      userAcceptedDataPolicy: true,
      protocol: "wss",
      metadata: { client_name: "ip0", client_version: "1" },
    }, {
      serverDiscovery: () => postStatus("正在选择 M-Lab 节点…"),
      downloadStart: () => postStatus("正在测试下载…"),
      uploadStart: () => postStatus("正在测试上传…"),
      downloadComplete: record("download"),
      uploadComplete: record("upload"),
      error: () => { hadError = true; },
    });
    self.postMessage({ done: true, metrics, partial: hadError || code !== 0 });
  } catch {
    self.postMessage({ done: true, metrics, partial: true });
  }
};
