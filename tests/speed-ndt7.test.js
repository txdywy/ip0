import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const code = readFileSync(new URL("../public/vendor/ndt7-0.1.5/ip0-worker-v2.js", import.meta.url), "utf8");
async function runNdt(drive) {
  const messages = [];
  const self = { postMessage: (m) => messages.push(JSON.parse(JSON.stringify(m))) };
  const context = { self, drive, assert };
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
  return messages.at(-1);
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
