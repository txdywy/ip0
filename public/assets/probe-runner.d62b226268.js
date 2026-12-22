function waitForResult(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

class AddressFamilyMismatch extends Error {
  constructor(family) {
    super(`连接走了 ${family}`);
    this.family = family;
  }
}

// Each detection owns its dual-stack requests, including concurrent card retries.
// budgetMs caps a row's hedged endpoints together: without it a third endpoint started at 5 s would
// hold the row (and the whole round) for 15 s when all of them are blocked.
export function createProbeRunner(fetchAddress, hedgeMs, earlyElapsed = () => 0, budgetMs = 10000) {
  const shared = new Map();

  async function fetchShared(provider, signal) {
    const { url } = provider;
    let entry = shared.get(url);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, consumers: 0 };
      entry.promise = fetchAddress(provider, controller.signal).finally(() => {
        entry.controller = null;
      });
      shared.set(url, entry);
    }
    entry.consumers += 1;
    try {
      return await waitForResult(entry.promise, signal);
    } finally {
      entry.consumers -= 1;
      if (entry.consumers === 0 && entry.controller) {
        shared.delete(url);
        entry.controller.abort();
      }
    }
  }

  async function attempt(provider, family, signal) {
    const result = await (provider.stack === "dual"
      ? fetchShared(provider, signal)
      : fetchAddress(provider, signal));
    if (result.family !== family) {
      result.dispose?.();
      throw new AddressFamilyMismatch(result.family);
    }
    return result;
  }

  // Slow endpoints can overlap. A last resort starts only after all earlier attempts fail.
  return function race({ providers, family }, onAttempt) {
    const hedged = new AbortController();
    const last = new AbortController();
    const failures = new Map();
    const running = new Set();
    let next = 0;
    let settled = false;
    let hedge;
    let budget;

    return new Promise((resolve) => {
      function finish(outcome) {
        settled = true;
        clearTimeout(hedge);
        clearTimeout(budget);
        hedged.abort();
        last.abort();
        resolve({ ...outcome, failures });
      }

      // The shared time is up: give up on every hedged endpoint, then let a last resort have its turn.
      function expire() {
        for (; providers[next] && !providers[next].lastResort; next += 1) failures.set(next, new Error("未开始"));
        for (const index of running) {
          if (providers[index].lastResort) continue;
          running.delete(index);
          failures.set(index, new Error("请求超时"));
        }
        hedged.abort();
        launch();
      }

      function launch(hedging = false) {
        clearTimeout(hedge);
        if (settled) return;
        const provider = providers[next];
        if (!provider) {
          if (!running.size) finish({});
          return;
        }
        if (provider.lastResort && (hedging || running.size)) return;

        const index = next++;
        running.add(index);
        const delay = Math.max(0, hedgeMs - earlyElapsed(provider));
        onAttempt(index, provider);
        attempt(provider, family, (provider.lastResort ? last : hedged).signal).then(
          (result) => {
            if (settled || !running.has(index)) result.dispose?.();
            else finish({ result, provider, index });
          },
          (error) => {
            if (settled || !running.delete(index)) return;
            failures.set(index, error);
            launch();
          },
        );
        hedge = setTimeout(() => launch(true), delay);
      }

      // On a slow link the early request can be old before this module runs. Count at most one hedge
      // delay of it, so the fallbacks get the same time as in any other round.
      budget = setTimeout(expire, budgetMs - Math.min(hedgeMs, earlyElapsed(providers[0])));
      launch();
    });
  };
}

// See dnsExit in endpoints.js. Whether the names load does not matter, only that they were looked up, so
// a blocked or slow one holds the check for touchMs at most.
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function findResolvers(service, { ask, touch, wait = pause, touchMs = 4000 }) {
  const id = service.id.read(await ask(service.id));
  if (!id) throw new Error("回显格式异常");
  await Promise.race([Promise.all(service.names(id).map(touch)), wait(touchMs)]);
  for (const delay of [0, 1000, 2000]) {
    if (delay) await wait(delay);
    const servers = service.read(await ask(service.result(id)));
    if (servers.length) return servers;
  }
  throw new Error("没有回显 DNS 服务器");
}

// One ICE gather per server per check. Deliver each family as soon as it arrives;
// a losing hedge must not close the other family's still-active connection.
export function createStunPool(gather) {
  const servers = new Map();
  function start(url) {
    const controller = new AbortController();
    const pending = new Map();
    const started = performance.now();
    const entry = { controller, consumers: 0, rows: new Map() };
    const addresses = [];
    for (const family of ["IPv4", "IPv6"]) {
      const promise = new Promise((resolve) => pending.set(family, resolve));
      entry.rows.set(family, promise);
    }
    function settle(family, error) {
      pending.get(family)?.({ data: [...addresses], ms: Math.round(performance.now() - started), error });
      pending.delete(family);
    }
    function finish(error) {
      for (const family of pending.keys()) settle(family, error);
    }
    gather(url, controller.signal, (family, address) => {
      if (!pending.has(family)) return;
      addresses.push(address);
      settle(family);
      if (!pending.size) controller.abort();
    }).then(() => finish(), finish);
    return entry;
  }
  return async ({ url, stack }, signal) => {
    if (signal.aborted) throw signal.reason;
    if (!servers.has(url)) servers.set(url, start(url));
    const entry = servers.get(url);
    entry.consumers++;
    try {
      const result = await waitForResult(entry.rows.get(stack), signal);
      if (result.error) throw result.error;
      return result;
    } finally {
      // A row that joins after the last one left must start a new gather, not inherit an abort.
      if (!--entry.consumers) {
        entry.controller.abort();
        if (servers.get(url) === entry) servers.delete(url);
      }
    }
  };
}
