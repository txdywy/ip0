import { t } from "./i18n.a3a69d1099.js";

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
    super(t("err.family", { family }));
    this.family = family;
  }
}

// Each detection owns its dual-stack requests, including concurrent card retries.
export function createProbeRunner(fetchAddress, hedgeMs, earlyElapsed = () => 0) {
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
    const controller = new AbortController();
    const failures = new Map();
    let next = 0;
    let pending = 0;
    let settled = false;
    let hedge;

    return new Promise((resolve) => {
      function finish(outcome) {
        settled = true;
        clearTimeout(hedge);
        controller.abort();
        resolve({ ...outcome, failures });
      }

      function launch(hedged = false) {
        clearTimeout(hedge);
        if (settled) return;
        const provider = providers[next];
        if (!provider) {
          if (pending === 0) finish({});
          return;
        }
        if (provider.lastResort && (hedged || pending > 0)) return;

        const index = next++;
        pending += 1;
        const delay = Math.max(0, hedgeMs - earlyElapsed(provider));
        onAttempt(index, provider);
        attempt(provider, family, controller.signal).then(
          (result) => {
            if (settled) result.dispose?.();
            else finish({ result, provider, index });
          },
          (error) => {
            pending -= 1;
            if (settled) return;
            failures.set(index, error);
            launch();
          },
        );
        hedge = setTimeout(() => launch(true), delay);
      }

      launch();
    });
  };
}
