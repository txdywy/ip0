// Keep third-party WebSocket workers within a terminable, opt-in test.
// v5: if a direction drops mid-test, ndt7.js resolves without calling its *Complete callback;
// fall back to the last live client reading for that direction and mark the run partial.
// v6: ndt7.js starts its download/upload workers from inside this worker. Safari and iOS before
// 15.5 cannot create nested workers, so say so before contacting M-Lab instead of failing later.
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
  if (typeof Worker === "undefined") {
    self.postMessage({ done: true, unsupported: true, metrics: {}, partial: true });
    return;
  }
  const metrics = {};
  let hadError = false;
  let lastServerUpload;
  let uploadSource;
  let lastSampleAt = -Infinity;
  const lastClient = {};
  const postSample = (direction, { Source, Data }) => {
    if (Source !== "client" || !positive(Data?.MeanClientMbps) || !positive(Data.ElapsedTime)) return;
    lastClient[direction] = Data.MeanClientMbps;
    const now = performance.now();
    if (now - lastSampleAt < 290) return;
    lastSampleAt = now;
    self.postMessage({ sample: { direction, mbps: Data.MeanClientMbps, elapsed: Data.ElapsedTime } });
  };
  const postStatus = (status) => self.postMessage({ status });
  try {
    const code = await module.exports.test({
      userAcceptedDataPolicy: true,
      protocol: "wss",
      metadata: { client_name: "ip0", client_version: "6" },
    }, {
      serverDiscovery: () => postStatus("正在选择 M-Lab 节点…"),
      downloadStart: () => postStatus("正在测试下载…"),
      uploadStart: () => { lastSampleAt = -Infinity; postStatus("正在测试上传…"); },
      downloadMeasurement: (data) => postSample("download", data),
      downloadComplete: ({ LastClientMeasurement }) => {
        const value = LastClientMeasurement?.MeanClientMbps;
        if (positive(value)) metrics.download = value;
      },
      uploadMeasurement: (sample) => {
        const { Source, Data } = sample;
        postSample("upload", sample);
        if (Source === "server") {
          const value = serverMbps(Data);
          if (positive(value)) {
            lastServerUpload = value;
            self.postMessage({ uploadServerMbps: value });
          }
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
    const fellBack = fallBack();
    self.postMessage({ done: true, metrics, uploadSource, partial: hadError || code !== 0 || fellBack });
  } catch {
    fallBack();
    self.postMessage({ done: true, metrics, uploadSource, partial: true });
  }
  // Fill a direction that never completed from its last live reading; true if anything was filled.
  function fallBack() {
    let filled = false;
    if (!positive(metrics.download) && positive(lastClient.download)) {
      metrics.download = lastClient.download;
      filled = true;
    }
    if (!positive(metrics.upload) && positive(lastServerUpload ?? lastClient.upload)) {
      metrics.upload = lastServerUpload ?? lastClient.upload;
      uploadSource = lastServerUpload === undefined ? "client" : "server";
      filled = true;
    }
    return filled;
  }
};
