// Keep third-party WebSocket workers within a terminable, opt-in test.
const module = { exports: {} };
importScripts("./ndt7.js");

const positive = (value) => Number.isFinite(value) && value > 0;
function serverMbps(sample) {
  const app = sample?.AppInfo;
  if (!positive(app?.NumBytes) || !positive(app?.ElapsedTime)) return undefined;
  // NDT7 AppInfo elapsed time is in microseconds: bits/µs is already Mbps.
  return app.NumBytes * 8 / app.ElapsedTime;
}

self.onmessage = async () => {
  self.onmessage = null;
  const metrics = {};
  let hadError = false;
  let lastServerUpload;
  let uploadSource;
  const postStatus = (status) => self.postMessage({ status });
  try {
    const code = await module.exports.test({
      userAcceptedDataPolicy: true,
      protocol: "wss",
      metadata: { client_name: "ip0", client_version: "2" },
    }, {
      serverDiscovery: () => postStatus("正在选择 M-Lab 节点…"),
      downloadStart: () => postStatus("正在测试下载…"),
      uploadStart: () => postStatus("正在测试上传…"),
      downloadComplete: ({ LastClientMeasurement }) => {
        const value = LastClientMeasurement?.MeanClientMbps;
        if (positive(value)) metrics.download = value;
      },
      uploadMeasurement: ({ Source, Data }) => {
        if (Source === "server") {
          const value = serverMbps(Data);
          if (positive(value)) lastServerUpload = value;
        }
      },
      uploadComplete: ({ LastClientMeasurement, LastServerMeasurement }) => {
        const server = serverMbps(LastServerMeasurement) ?? lastServerUpload;
        const client = LastClientMeasurement?.MeanClientMbps;
        if (positive(server)) {
          uploadSource = "server";
          metrics.upload = server;
        } else if (positive(client)) {
          // Official client reports bytes handed off minus bytes still buffered.
          uploadSource = "client";
          metrics.upload = client;
        }
      },
      error: () => { hadError = true; },
    });
    self.postMessage({ done: true, metrics, uploadSource, partial: hadError || code !== 0 });
  } catch {
    self.postMessage({ done: true, metrics, uploadSource, partial: true });
  }
};
