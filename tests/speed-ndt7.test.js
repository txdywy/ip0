import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const code = readFileSync(new URL("../public/vendor/ndt7-0.1.5/ip0-worker-v7.js", import.meta.url), "utf8");
async function runNdt(drive, stream = false, { nestedWorkers = true } = {}) {
  const messages = [];
  const self = { postMessage: (m) => messages.push(JSON.parse(JSON.stringify(m))) };
  const context = { self, drive, assert, performance: { now: () => 500 }, ...(nestedWorkers ? { Worker: class {} } : {}) };
  const simulate = `
    function importScripts() {
      module.exports.test = async (config, callbacks) => {
        assert.equal(config.userAcceptedDataPolicy, true);
        return drive(callbacks);
      };
    }
  `;
  runInNewContext(simulate + code, context);
  await self.onmessage();
  return stream ? messages : messages.at(-1);
}
const good = { AppInfo: { NumBytes: 2_500_000, ElapsedTime: 1_000_000 } };

test("NDT7 remembers valid server throughput if the final sample only contains TCPInfo", async () => {
  const result = await runNdt((c) => {
    c.downloadComplete({ LastClientMeasurement: { MeanClientMbps: 42 } });
    c.uploadMeasurement({ Source: "server", Data: good });
    c.uploadMeasurement({ Source: "server", Data: { AppInfo: { NumBytes: 0, ElapsedTime: 90000 } } });
    c.uploadComplete({ LastServerMeasurement: { TCPInfo: {} }, LastClientMeasurement: { MeanClientMbps: 19 } });
    return 0;
  });
  assert.deepEqual(result, { done: true, metrics: { download: 42, upload: 20 }, uploadSource: "server", partial: false });
});

test("NDT7 labels a completed client estimate and never fabricates a failed upload", async () => {
  const client = await runNdt((c) => { c.uploadComplete({ LastClientMeasurement: { MeanClientMbps: 19 } }); return 0; });
  assert.equal(client.metrics.upload, 19);
  assert.equal(client.uploadSource, "client");
  const failed = await runNdt((c) => { c.error("upload failed"); return 16; });
  assert.deepEqual(failed, { done: true, metrics: {}, partial: true });
});


test("NDT7 streams only throttled positive client measurements for the new display", async () => {
  const messages = await runNdt((c) => {
    c.downloadMeasurement({Source: "server", Data: good});
    c.downloadMeasurement({Source: "client", Data: {MeanClientMbps: 0, ElapsedTime: 1}});
    c.downloadMeasurement({Source: "client", Data: {MeanClientMbps: 17, ElapsedTime: 4, NumBytes: 540000}});
    c.downloadMeasurement({Source: "client", Data: {MeanClientMbps: 18, ElapsedTime: 5}});
    c.uploadStart();
    c.uploadMeasurement({Source: "client", Data: {MeanClientMbps: 10, ElapsedTime: 2, IPAddress: "fixture-not-forwarded"}});
    return 0;
  }, true);
  assert.deepEqual(messages.filter(m => m.sample), [
    {sample: {direction: "download", mbps: 17, elapsed: 4}},
    {sample: {direction: "upload", mbps: 10, elapsed: 2}},
  ]);
});

test("NDT7 keeps the last live reading when a direction drops before completing", async () => {
  const result = await runNdt((c) => {
    c.downloadMeasurement({ Source: "client", Data: { MeanClientMbps: 87, ElapsedTime: 6 } });
    // The socket closed early: ndt7.js resolves without calling downloadComplete.
    c.uploadStart();
    c.uploadMeasurement({ Source: "client", Data: { MeanClientMbps: 12, ElapsedTime: 3 } });
    c.uploadComplete({ LastClientMeasurement: { MeanClientMbps: 21 } });
    return 0;
  });
  assert.deepEqual(result, { done: true, metrics: { download: 87, upload: 21 }, uploadSource: "client", partial: true });
});

test("interrupted NDT7 upload preserves the last server-confirmed sample over the estimate", async () => {
  const messages = await runNdt((callbacks) => {
    callbacks.uploadStart();
    callbacks.uploadMeasurement({ Source: "client", Data: { MeanClientMbps: 12, ElapsedTime: 3 } });
    callbacks.uploadMeasurement({ Source: "server", Data: good });
    return 16;
  }, true);
  assert.deepEqual(messages.at(-2), { uploadServerMbps: 20 });
  assert.deepEqual(messages.at(-1), { done: true, metrics: { upload: 20 }, uploadSource: "server", partial: true });
});

test("NDT7 reports a browser without nested workers before contacting M-Lab", async () => {
  let started = false;
  const result = await runNdt(() => { started = true; return 0; }, false, { nestedWorkers: false });
  assert.equal(started, false);
  assert.deepEqual(result, { done: true, unsupported: true, metrics: {}, partial: true });
});

test("real NDT driver cannot promote a watchdog timeout to a completed transfer", async () => {
  const driver = readFileSync(new URL("../public/vendor/ndt7-0.1.5/ndt7-ip0-v7.js", import.meta.url), "utf8");
  for (const mode of ["complete", "stalled", "no connection"]) {
    const self = { postMessage(message) { if (message.done) this.result = message; } };
    class Worker {
      postMessage() {
        if (mode === "no connection") return;
        this.onmessage({data: {MsgType: "start"}});
        this.onmessage({data: {MsgType: "measurement", Source: "client",
          ClientData: { ElapsedTime: mode === "complete" ? 9.8 : 0.3, MeanClientMbps: 12 }}});
        if (mode === "complete") this.onmessage({data: {MsgType: "complete"}});
      }
      terminate() {}
    }
    const context = {
      self, Worker, performance, URL, URLSearchParams, clearTimeout,
      setTimeout: fn => setTimeout(fn, 0),
      fetch: async () => ({ json: async () => ({ results: [{ urls: {} }] }) }),
      importScripts(name) {
        assert.equal(name, "./ndt7-ip0-v7.js");
        runInNewContext(driver, context);
      },
    };
    runInNewContext(code, context);
    await self.onmessage();
    assert.equal(self.result.partial, mode !== "complete", mode);
    assert.equal(!!self.result.timedOut, mode !== "complete", mode);
    assert.equal(self.result.metrics.download, mode === "no connection" ? undefined : 12);
    assert.equal(self.result.metrics.upload, mode === "no connection" ? undefined : 12);
  }
});
