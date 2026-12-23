import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const origin = "https://ip0.hackx64.eu.org";
const publicDir = new URL("../public/", import.meta.url);
const files = new Map([
  ["/", "index.html"],
  ["/probe/", "probe/index.html"],
  ["/robots.txt", "robots.txt"],
  ["/sitemap.xml", "sitemap.xml"],
  ["/llms.txt", "llms.txt"],
  ["/og.png", "og.png"],
  ["/apple-touch-icon.png", "apple-touch-icon.png"],
  ...["app.js", "lib.js", "endpoints.js", "probe-runner.js", "analytics.js", "style.css", "favicon.svg", "sw.js", "fonts/TwemojiCountryFlags.woff2"]
    .map((file) => ["/" + file, file]),
]);
const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  png: "image/png",
};
const unavailable = { status: 503, body: "fixture unavailable" };
const json = (value) => ({ contentType: "application/json", body: JSON.stringify(value) });
const txt = (value) => ({ contentType: "text/plain", body: value });
const subnet = (value) => json({ Status: 0, Answer: [{ type: 16, data: "edns0-client-subnet " + value }] });
const sourceHeaders = (await readFile(new URL("_headers", publicDir), "utf8")).trim().split(/\n\n/).map((section) => {
  const [path, ...lines] = section.split("\n");
  const entries = lines.map((line) => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()];
  });
  return [path, entries];
});

test.use({
  channel: process.env.IP0_BROWSER_CHANNEL,
  serviceWorkers: "block",
  launchOptions: ({ browserName }, use) => use(browserName === "chromium"
    ? { args: ["--host-resolver-rules=MAP * ~NOTFOUND"] } : {}),
});

const replies = {
  "uapis.cn": json({ ip: "45.76.10.20", region: "美国", isp: "Example" }),
  "myip.ipip.net": json({ data: { ip: "2001:db8::1", location: ["美国"] } }),
  "api.ipify.org": json({ ip: "8.8.4.4" }),
  "api6.ipify.org": json({ ip: "2001:db8::2" }),
  "dns.google": subnet("45.76.10.0/24"),
  "dns64.dns.google": subnet("2001:db8::/56"),
  "checkip.amazonaws.com": txt("192.0.2.7\n"),
  "checkip.global.api.aws": txt("192.0.2.7\n"),
  "1.1.1.1": txt("ip=198.18.0.7\ncolo=HKG\n"),
  "[2606:4700:4700::1111]": txt("ip=2001:db8::a\ncolo=HKG\n"),
  "ipwho.is": json({ success: true, country: "美国", country_code: "US" }),
  "www.googletagmanager.com": { contentType: "text/javascript", body: "window.gaLoaded = true;" },
};

const fingerprint = /^\/assets\/[a-z-]+\.[0-9a-f]{10}\.(?:js|css)$/;
async function useFixtures(context, override = () => undefined, stunAddress = null) {
  await context.addInitScript((address) => {
    window.fixtureStunRequests = [];
    window.RTCPeerConnection = class extends EventTarget {
      constructor({ iceServers }) {
        super();
        window.fixtureStunRequests.push(iceServers[0].urls);
      }
      close() {}
      createDataChannel() {}
      async createOffer() {}
      async setLocalDescription() {
        if (address) this.dispatchEvent(Object.assign(new Event("icecandidate"), {
          candidate: { type: "srflx", address },
        }));
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
      }
    };
  }, stunAddress);
  const hits = new Map();
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const key = url.hostname + url.pathname;
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    if (url.origin === origin && (files.has(url.pathname) || fingerprint.test(url.pathname) || /^\/vendor\/[a-z0-9.-]+\/[a-z0-9.-]+\.js$/.test(url.pathname))) {
      const file = files.get(url.pathname) ?? url.pathname.slice(1);
      const headers = Object.fromEntries(sourceHeaders
        .filter(([path]) => path === "/*" || path === url.pathname || (path === "/assets/*" && fingerprint.test(url.pathname)))
        .flatMap(([, entries]) => entries));
      await route.fulfill({
        headers,
        contentType: types[file.split(".").at(-1)],
        body: await readFile(new URL(file, publicDir)),
      });
      return;
    }
    const reply = await override(url, count) ?? replies[url.hostname] ?? unavailable;
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*" },
      ...reply,
    });
  });
  return (key) => hits.get(key) ?? 0;
}

const open = (page) => page.goto(origin + "/", { waitUntil: "domcontentloaded" });
const mainDone = (page) => expect(page.locator("#summary")).toContainText("检测完成");
const analyticsPath = "www.googletagmanager.com/gtag/js";

test("recomputes Google matches immediately and after a failed card retry", async ({ context, page }) => {
  let retrying = false;
  const resume = Promise.withResolvers();
  const began = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }) => {
    if (hostname === "api.ipify.org") return unavailable;
    if (hostname === "uapis.cn" && retrying) {
      began.resolve();
      await resume.promise;
      return unavailable;
    }
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#domestic-v6 [data-ip]")).toHaveText("2001:db8::1");
  await expect(page.locator("#domestic-v6 [data-source]")).toHaveText("myip.ipip.net");
  const notes = page.locator("#google [data-details]");
  await expect(notes).toContainText("国内出口落在此网段");
  retrying = true;
  try {
    await page.locator("#domestic .retry").click();
    await began.promise;
    await expect(notes).toHaveText("");
  } finally {
    resume.resolve();
  }
  await expect(page.locator("#domestic [data-ip]")).toHaveText("—");
  await expect(notes).toHaveText("");
});

test("removes legacy IP keys and expires the page's memory cache", async ({ context, page }) => {
  const hits = await useFixtures(context);
  await context.addInitScript(() => {
    if (window !== top) return;
    localStorage.setItem("ip0:geo:8.8.4.4", '{"text":"old cache"}');
    localStorage.setItem("ip0:geo:1.2.3.4", '{"text":"another old cache"}');
    localStorage.setItem("test-preference", "keep");
  });
  const now = new Date("2026-11-23T00:00:00Z");
  await page.clock.setFixedTime(now);
  await open(page);
  await mainDone(page);
  const key = "ipwho.is/8.8.4.4";
  const geo = page.locator("#overseas [data-geo-text]");
  await expect(geo).toHaveText("美国");
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["test-preference"]);
  await page.locator("#overseas .retry").click();
  await expect(geo).toHaveText("美国");
  expect(hits(key)).toBe(1);

  await page.clock.setFixedTime(new Date(now.getTime() + 48 * 3600 * 1000));
  await page.locator("#overseas .retry").click();
  await expect.poll(() => hits(key)).toBe(2);
  await expect(geo).toHaveText("美国");
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["test-preference"]);
});

test("retains the first sample when the exit changes and runs GA after sampling", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const followUp = Promise.withResolvers();
  const hits = await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "api.ipify.org" && count === 2) {
      followUp.resolve();
      await release.promise;
      return json({ ip: "2001:db8::5" });
    }
  });
  await open(page);
  await followUp.promise;
  try {
    await mainDone(page);
    await expect(page.locator("#extra-count")).toHaveText(/已取得/);
    await expect(page.locator("#overseas [data-latency]")).toHaveAttribute("title", /正在复测/);
    expect(hits(analyticsPath)).toBe(0);
  } finally {
    release.resolve();
  }
  await expect(page.locator("#overseas [data-ip]")).toHaveText("8.8.4.4");
  await expect(page.locator("#overseas [data-latency]")).toHaveAttribute("title", /复测返回的地址已变化/);
  await expect(page.locator("#overseas [data-latency-value]")).toHaveText(/^首次 \d+ ms$/);
  await expect(page.locator("#overseas [data-sample-note]")).toHaveText(/复测返回的地址已变化/);
  await expect(page.locator("#route-summary")).toHaveAttribute("data-route", "changed");
  await expect.poll(() => hits(analyticsPath)).toBe(1);
});

test("a slow diagnostic does not suppress the homepage Analytics pageview", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const followUp = Promise.withResolvers();
  const hits = await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "api.ipify.org" && count === 2) {
      followUp.resolve();
      await release.promise;
    }
  });
  await page.clock.install();
  await page.goto(origin, { referer: "https://example.org/private?q=sensitive#draft" });
  await followUp.promise;
  try {
    expect(hits(analyticsPath)).toBe(0);
    await page.clock.fastForward(2300);
    await expect.poll(() => hits(analyticsPath)).toBe(1);
    const config = await page.evaluate(() => {
      const entry = window.dataLayer.find(item => item[0] === "config");
      return Array.from(entry);
    });
    expect(config[2]).toMatchObject({
      page_location: origin + "/",
      page_referrer: "https://example.org",
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    });
  } finally {
    release.resolve();
  }
  await expect(page.locator("#overseas [data-latency]")).not.toHaveAttribute("title", /正在复测/);
  expect(hits(analyticsPath)).toBe(1);
});

test("noncanonical homepage parameters stay outside Google Analytics", async ({ context, page }) => {
  const hits = await useFixtures(context);
  await page.clock.install();
  await page.goto(origin + "/?local-diagnostics=private#sample");
  await mainDone(page);
  await page.clock.fastForward(2300);
  expect(hits(analyticsPath)).toBe(0);
});

test("completes and retries the main checks while a folded panel is still running", async ({ context, page }) => {
  let secondRound = false;
  const release = Promise.withResolvers();
  const trace = Promise.withResolvers();
  const hits = await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "1.1.1.1" && count === 1) {
      trace.resolve();
      await release.promise;
    }
    if (hostname === "api.ipify.org" && secondRound) return json({ ip: "192.0.2.7" });
    if (hostname === "checkip.amazonaws.com" && count > 2) return txt("192.0.2.8\n");
  });
  await open(page);
  await trace.promise;
  try {
    await mainDone(page);
    await expect(page.locator("#extra-count")).toHaveText("检测中");
    await expect(page.locator("#aws [data-ip]").first()).toHaveText("192.0.2.7");
    await expect(page.locator("#refresh")).toBeEnabled();
    secondRound = true;
    await page.locator("#refresh").click();
    await mainDone(page);
    await expect(page.locator("#overseas [data-ip]")).toHaveText("192.0.2.7");
    await expect(page.locator("#verdict-lines")).not.toContainText("AWS 与海外检测使用同一个出口");
    await expect(page.locator("#aws [data-copy]").first()).toBeDisabled();
    await expect(page.locator("#aws [data-status]").first()).toHaveText("本轮等待检测");
    expect(hits("1.1.1.1/cdn-cgi/trace")).toBe(1);
  } finally {
    release.resolve();
  }
  await expect(page.locator("#extra-count")).toHaveText("3 / 4 已取得");
  await expect(page.locator("#aws [data-ip]").first()).toHaveText("192.0.2.8");
  await expect(page.locator("#verdict-lines")).toContainText("特殊用途地址");
  await expect(page.locator("#verdict-lines")).not.toContainText("AWS 与");
  await expect(page.locator("#aws [data-copy]").first()).toBeEnabled();
  await page.locator("#extra-panel summary").click();
  await expect(page.locator("#aws .address").nth(1).locator("[data-status]")).toHaveText("IPv6 未验证");
  await expect(page.locator("#aws [data-geo-text]").first()).toHaveText("文档示例地址");
  expect(hits("ipwho.is/192.0.2.7")).toBe(0);
});

test("validates both samples returned through the Cloudflare sandbox", async ({ context, page }) => {
  const hits = await useFixtures(context, ({ hostname }, count) => {
    if (hostname === "1.1.1.1" && count === 2) return txt("ip=198.18.0.8\n");
  });
  await open(page);
  await expect(page.locator("#extra-count")).toHaveText("3 / 4 已取得");
  await page.locator("#extra-panel summary").click();
  const rows = page.locator("#cloudflare .address");
  await expect(rows.first().locator("[data-ip]")).toHaveText("198.18.0.7");
  await expect(rows.first().locator("[data-latency]")).toHaveAttribute("title", /复测返回的地址已变化/);
  await expect(rows.nth(1).locator("[data-latency-value]")).toHaveText(/^复测 \d+ ms$/);
  expect(hits("1.1.1.1/cdn-cgi/trace")).toBe(2);
  expect(hits("[2606:4700:4700::1111]/cdn-cgi/trace")).toBe(2);
  await expect(page.locator('iframe[title="IP 探测"]')).toHaveCount(0);
});

test("runs the domestic IPv6 JSONP echo only inside the probe sandbox", async ({ context, page }) => {
  const hits = await useFixtures(context, (url) => {
    if (url.hostname !== "ipv6.testipv6.cn") return;
    const body = `${url.searchParams.get("callback")}({"ip":"2001:db8::3","type":"ipv6"})`;
    return { contentType: "text/javascript", body };
  });
  const violations = [];
  page.on("console", (message) => {
    if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text());
  });
  await open(page);
  await mainDone(page);
  await page.locator("#ipv6-panel summary").click();
  const row = page.locator("#domestic-v6");
  await expect(row.locator("[data-ip]")).toHaveText("2001:db8::3");
  await expect(row.locator("[data-source]")).toHaveText("ipv6.testipv6.cn");
  // The second load in the same frame is the reused-connection sample.
  await expect(row.locator("[data-latency-value]")).toHaveText(/^复测 \d+ ms$/);
  expect(hits("ipv6.testipv6.cn/ip/")).toBe(2);
  expect(hits("ip0.hackx64.eu.org/probe/")).toBeGreaterThanOrEqual(1);
  await expect(page.locator('iframe[title="IP 探测"]')).toHaveCount(0);
  expect(await page.evaluate(() => "receiveProbe" in window)).toBe(false);
  expect(violations).toEqual([]);
});

test("a JSONP body that never calls back fails at once and falls back", async ({ context, page }) => {
  await useFixtures(context, ({ hostname }) => {
    if (hostname === "ipv6.testipv6.cn") return { contentType: "text/javascript", body: "/* maintenance */" };
  });
  await open(page);
  await mainDone(page);
  await page.locator("#ipv6-panel summary").click();
  const row = page.locator("#domestic-v6");
  await expect(row.locator("[data-ip]")).toHaveText("2001:db8::1");
  await expect(row).toContainText("ipv6.testipv6.cn：回显格式异常");
});

test("loading animations run only where they can be seen and stop once the checks finish", async ({ context, page }) => {
  const release = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }) => {
    if (hostname === "uapis.cn" || hostname === "api6.ipify.org") await release.promise;
  });
  await open(page);
  await expect(page.locator("html")).not.toHaveClass(/booting/);
  const running = (selector) => page.evaluate((selector) => document.getAnimations()
    .filter((animation) => animation.playState === "running" && animation.effect?.target?.closest(selector)).length, selector);
  try {
    await expect.poll(() => running("#domestic")).toBeGreaterThan(0);
    // A closed panel's rows are still loading, but nothing there can be seen.
    await expect(page.locator("#overseas-v6 .address")).toHaveAttribute("data-state", "loading");
    expect(await running("#ipv6-panel .card")).toBe(0);
    const summary = page.locator("#ipv6-panel summary");
    await summary.click();
    await expect.poll(() => running("#ipv6-panel .card")).toBeGreaterThan(0);
    // Closing stops them at once, and reopening a row that is still loading starts them again.
    await summary.click();
    await expect.poll(() => running("#ipv6-panel .card")).toBe(0);
    await summary.click();
    await expect.poll(() => running("#ipv6-panel .card")).toBeGreaterThan(0);
    await summary.click();
  } finally {
    release.resolve();
  }
  await mainDone(page);
  await expect(page.locator("#extra-count")).not.toHaveText(/检测中|等待/);
  // Nothing keeps ticking on the main thread after the page has settled.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === "running").length)).toBe(0);
});

test("overlapping requests to one URL each keep their own latency", async ({ context, page }) => {
  let slow = false;
  let dnsHits = 0;
  await useFixtures(context, async ({ hostname }) => {
    if (hostname !== "dns.google" || !slow) return;
    // The Google IPv4 card's retry is slow; the Google IPv6 card's retry starts later and ends first.
    dnsHits += 1;
    await new Promise((resolve) => setTimeout(resolve, dnsHits === 1 ? 900 : 100));
    return subnet("45.76.10.0/24");
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#extra-count")).not.toHaveText(/检测中|等待/);
  slow = true;
  await page.locator("#ipv6-panel summary").click();
  await page.locator("#google .retry").click();
  await expect.poll(() => dnsHits).toBe(1);
  await page.waitForTimeout(150);
  await page.locator("#google-v6 .retry").click();
  await expect.poll(() => dnsHits).toBe(2);
  await expect(page.locator("#google .retry")).not.toHaveAttribute("data-spinning");
  await expect(page.locator("#google-v6 .retry")).not.toHaveAttribute("data-spinning");
  const latency = page.locator("#google .address").first().locator("[data-latency]");
  await expect(latency).toHaveAttribute("title", /首次请求 \d+ ms/);
  const ms = Number((await latency.getAttribute("title")).match(/首次请求 (\d+) ms/)[1]);
  expect(ms).toBeGreaterThanOrEqual(850);
});

test("latency keeps using Resource Timing after its buffer fills up", async ({ context, page }) => {
  await useFixtures(context);
  await open(page);
  await mainDone(page);
  const recorded = await page.evaluate(async () => {
    performance.setResourceTimingBufferSize(2);
    for (const path of ["/robots.txt", "/sitemap.xml", "/llms.txt"]) await (await fetch(path, { cache: "no-store" })).text();
    // Entries that arrive while the buffer is full are added once the event handler made room.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return performance.getEntriesByName(new URL("/llms.txt", location.href).href, "resource").length;
  });
  expect(recorded).toBe(1);
});

test("rechecks the URL before adding Analytics", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const followUp = Promise.withResolvers();
  const hits = await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "api.ipify.org" && count === 2) {
      followUp.resolve();
      await release.promise;
    }
  });
  await context.addInitScript(() => {
    document.addEventListener("ip0:measurements-done", () => {
      document.documentElement.dataset.measurementsDone = "";
    });
  });
  await open(page);
  await followUp.promise;
  try {
    await page.evaluate(() => { location.hash = "local-test"; });
  } finally {
    release.resolve();
  }
  await expect(page.locator("html")).toHaveAttribute("data-measurements-done", "");
  expect(hits(analyticsPath)).toBe(0);
});

test("summarises the split and copies a plain-text report", async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await useFixtures(context);
  await open(page);
  await mainDone(page);
  const lines = page.locator("#verdict-lines li");
  await expect(lines.first()).toHaveText("国内和海外检测使用不同出口");
  // The fixture's domestic IP 45.76.10.20 lies inside Google's 45.76.10.0/24.
  await expect(lines.filter({ hasText: "Google" })).toHaveText("国内出口落在 Google DNS 回显网段内");
  await expect(page.locator("#extra-count")).toHaveText("3 / 4 已取得");
  await expect(lines.filter({ hasText: "WebRTC" })).toHaveCount(0);
  expect(await page.evaluate(() => window.fixtureStunRequests)).toEqual([]);
  await expect(page.locator('#glance a[href="#overseas"] .glance-ip')).toHaveText("8.8.4.4");

  await page.locator("#copy-all").click();
  await expect(page.locator("#copy-all")).toHaveText("已复制");
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("【IPv4】");
  expect(report).toContain("海外：8.8.4.4");
  expect(report).toContain("【诊断】");
  await expect(page.locator("#copy-all")).toHaveText("复制全部", { timeout: 3000 });
});


test("reports the observed IPv6 STUN result and offers manual copying", async ({ context, page }) => {
  await useFixtures(context, ({ hostname }) => hostname === "api6.ipify.org"
    ? json({ ip: "2606:4700::2" }) : undefined, "2606:4700::2");
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("denied"); } } });
    document.execCommand = () => false;
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#extra-count")).toHaveText("3 / 4 已取得");
  expect(await page.evaluate(() => window.fixtureStunRequests)).toEqual([]);
  await page.locator("#extra-panel summary").click();
  expect(await page.evaluate(() => window.fixtureStunRequests)).toEqual([]);
  await expect(page.locator("#webrtc .address").first()).toBeHidden();
  await page.locator("#enable-webrtc").click();
  await expect(page.locator("#webrtc .address").first()).toBeVisible();
  await expect(page.locator("#extra-count")).toHaveText("4 / 6 已取得");
  await expect(page.locator("#webrtc [data-details]").last()).toHaveText("与海外检测出口一致");
  expect(await page.evaluate(() => window.fixtureStunRequests.length)).toBeGreaterThan(0);
  await expect(page.locator("#webrtc [data-source] a")).toHaveCount(0);
  await expect(page.locator("#webrtc [data-source]").first()).toContainText("stun.");
  await expect(page.locator("#overseas [data-source] a")).toHaveAttribute("href", /^https:\/\//);
  const lines = page.locator("#verdict-lines li");
  await expect(lines.filter({ hasText: "WebRTC" })).toHaveText([
    "WebRTC IPv4 未验证：未取得 STUN 回显",
    "WebRTC IPv6 STUN 回显 2606:4700::2，与海外检测出口一致",
  ]);
  await page.locator("#copy-all").click();
  const report = page.getByRole("textbox", { name: "检测报告" });
  await expect(report).toBeFocused();
  await expect(report).toHaveValue(/WebRTC IPv6 STUN 回显 2606:4700::2/);
});

test("backs off a rate-limited location provider until Retry-After expires", async ({ context, page }) => {
  const hits = await useFixtures(context, ({ hostname, pathname }) => {
    if (hostname !== "ipwho.is" || pathname !== "/8.8.4.4") return;
    return { status: 429, body: "", headers: {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "retry-after",
      "retry-after": "120",
    } };
  });
  const now = new Date("2026-11-23T00:00:00Z");
  await page.clock.setFixedTime(now);
  await open(page);
  const retry = page.locator("#overseas .retry");
  const geo = page.locator("#overseas [data-geo-text]");
  await expect(geo).toHaveText("归属地查询失败");
  await retry.click();
  await expect(geo).toHaveText("归属地查询失败");
  expect(hits("ipwho.is/8.8.4.4")).toBe(1);
  await page.clock.setFixedTime(new Date(now.getTime() + 121_000));
  await retry.click();
  await expect.poll(() => hits("ipwho.is/8.8.4.4")).toBe(2);
});

test("keeps the summary pending until concurrent main card retries finish", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "uapis.cn" && count === 2) {
      started.resolve();
      await release.promise;
    }
  });
  await open(page);
  await mainDone(page);
  const domestic = page.locator("#domestic .retry");
  const overseas = page.locator("#overseas .retry");
  const summary = page.locator("#summary");
  try {
    await domestic.click();
    await started.promise;
    await overseas.click();
    await expect(overseas).toBeEnabled();
    await expect(domestic).toBeDisabled();
    await expect(summary).toHaveText("正在重新检测…");
  } finally {
    release.resolve();
  }
  await expect(summary).toContainText("重新检测完成 · IPv4 已取得 3 / 3");
});

test("copies with the old command when the Clipboard API is missing or refused", async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read"], { origin });
  await useFixtures(context);
  await context.addInitScript(() => {
    navigator.clipboard.writeText = async () => { throw new Error("denied"); };
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#boot")).toHaveCount(0);
  const button = page.getByRole("button", { name: "复制国内 IPv4" });
  await button.click();
  await expect(button).toHaveText("已复制");
  await expect(button).toBeFocused();
  await expect(page.locator("#domestic .copy-address")).toBeHidden();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("45.76.10.20");
  await page.locator("#copy-all").click();
  await expect(page.locator("#copy-all")).toHaveText("已复制");
  await expect(page.locator("#copy-report")).toBeHidden();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/【IPv4】[\s\S]*【诊断】/);
});

test("a network without IPv6 does not turn the extra panel into a warning", async ({ context, page }) => {
  await useFixtures(context, ({ hostname }) => {
    if (/^(?:ipv6\.|api6\.|api-ipv6\.|dns64\.|\[)/.test(hostname) || hostname === "myip.ipip.net") return unavailable;
    if (hostname === "checkip.global.api.aws") return txt("45.76.10.20");
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#extra-count")).toHaveText("2 / 4 已取得 · 无 IPv6");
  await expect(page.locator("#extra-count")).toHaveAttribute("data-state", "");
});

test("selects an individual address for manual copying and clears it on retry", async ({ context, page }) => {
  await useFixtures(context);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.execCommand = () => false;
  });
  await open(page);
  await mainDone(page);

  await page.getByRole("button", { name: "复制国内 IPv4" }).click();
  const field = page.getByRole("textbox", { name: "国内 IPv4 手动复制" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("45.76.10.20");
  expect(await field.evaluate((input) => input.value.slice(input.selectionStart, input.selectionEnd))).toBe("45.76.10.20");
  await expect(page.locator("#copy-feedback")).toContainText("已选中文本");

  await page.locator("#domestic .retry").click();
  await expect(field).toBeHidden();
  await expect(page.locator("#domestic [data-copy]")).toHaveText("复制");
});

test("reports the current check status and the reasons for unavailable results", async ({ context, page }) => {
  const release = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }) => {
    if (hostname === "checkip.amazonaws.com") await release.promise;
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.execCommand = () => false;
  });
  await open(page);
  await mainDone(page);

  const copy = page.locator("#copy-all");
  const report = page.getByRole("textbox", { name: "检测报告" });
  try {
    await copy.click();
    await expect(report).toHaveValue(/检测仍在进行/);
    await expect(report).toHaveValue(/AWS IPv4：检测中/);
  } finally {
    release.resolve();
  }

  await expect(page.locator("#extra-count")).toHaveAttribute("data-state", "partial");
  await copy.click();
  await expect(report).not.toHaveValue(/检测仍在进行/);
  await expect(report).toHaveValue(/AWS IPv6：IPv6 未验证\s+checkip.global.api.aws：连接走了 IPv4/);
  await expect(report).toHaveValue(/WebRTC IPv6：未启用/);

  await page.locator("#refresh").click();
  await expect(report).toBeHidden();
});

test("updates the IPv6 count when its retry finishes before an IPv4 retry", async ({ context, page }) => {
  const release = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "uapis.cn" && count === 2) await release.promise;
  });
  await open(page);
  await mainDone(page);
  await page.locator("#ipv6-panel summary").click();

  try {
    await page.locator("#domestic .retry").click();
    const retry = page.locator("#overseas-v6 .retry");
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(page.locator("#ipv6-count")).toHaveText("3 / 3 已取得");
    await expect(page.locator("#summary")).toHaveText("正在重新检测…");
  } finally {
    release.resolve();
  }
});

test("shows the loading screen with real progress before styles and scripts arrive", async ({ context, page }) => {
  await useFixtures(context);
  const gate = Promise.withResolvers();
  await context.route(/\/assets\/(?:style\.[a-f0-9]{10}\.css|app\.[a-f0-9]{10}\.js)$/, async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await page.goto(origin + "/", { waitUntil: "commit" });
  const boot = page.locator("#boot");
  await expect(boot).toBeVisible();
  await expect(page.locator("#boot-step")).toContainText("正在加载样式");
  await expect(page.locator("#boot-step")).toContainText("/ 6");
  await expect(page.locator("h1")).toBeHidden();
  gate.resolve();
  await expect(boot).toHaveCount(0);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/booting/);
  await mainDone(page);
});

test("explains an outdated browser instead of loading forever", async ({ context, page }) => {
  const hits = await useFixtures(context);
  // Without replaceChildren the inline script treats the browser as too old for the page modules.
  await page.addInitScript(() => delete Element.prototype.replaceChildren);
  await open(page);
  await page.waitForTimeout(800); // Includes the 160 + 400 ms normal fade-out.
  await expect(page.locator(".address")).toHaveCount(0);
  await expect(page.locator("#boot-title")).toHaveText("当前浏览器版本过旧");
  await expect(page.locator("#boot-step")).toHaveText("请升级浏览器，或改用新版 Chrome、Edge、Safari、Firefox 打开。");
  await expect(page.locator("#boot-fill")).toBeHidden();
  // An old browser gets no early probe requests.
  expect(hits("uapis.cn/api/v1/network/myip")).toBe(0);
});

test.describe("in-app browsers", () => {
  test.use({ userAgent: "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/78.0 Mobile Safari/537.36 MicroMessenger/8.0.40" });
  test("point WeChat users to a system browser when theirs is too old", async ({ context, page }) => {
    await useFixtures(context);
    await page.addInitScript(() => delete Element.prototype.replaceChildren);
    await open(page);
    await expect(page.locator("#boot-title")).toHaveText("当前浏览器版本过旧");
    await expect(page.locator("#boot-step")).toHaveText("请点右上角「···」，选择「在浏览器打开」。");
  });
});

test("offers a reload when a page file fails to load", async ({ context, page }) => {
  await useFixtures(context);
  await context.route(/\/assets\/style\.[a-f0-9]{10}\.css$/, (route) => route.abort());
  await page.goto(origin + "/", { waitUntil: "commit" });
  await expect(page.locator("#boot-step")).toHaveText("有文件没能加载下来");
  await expect(page.locator("#boot-reload")).toBeVisible();
});

test("sends each row's first request before the app module arrives and reuses it", async ({ context, page }) => {
  const hits = await useFixtures(context);
  const order = [];
  context.on("request", (request) => {
    const { hostname, pathname } = new URL(request.url());
    if (hostname === "uapis.cn") order.push("uapis");
    if (/\/assets\/app\.[a-f0-9]{10}\.js$/.test(pathname)) order.push("app-requested");
  });
  // Registered after the fixtures, so it runs first: hold app.js back to show the early start.
  await context.route(/\/assets\/app\.[a-f0-9]{10}\.js$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    order.push("app-served");
    await route.fallback();
  });
  await open(page);
  await mainDone(page);
  expect(order.indexOf("uapis")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("uapis")).toBeLessThan(order.indexOf("app-served"));
  expect(hits("uapis.cn/api/v1/network/myip")).toBe(1);
  expect(hits("api.ipify.org/")).toBe(2);
  await expect(page.locator("#overseas [data-ip]")).toHaveText("8.8.4.4");
});

test("still loads the stylesheet if the inline loading script is blocked", async ({ context, page }) => {
  await useFixtures(context);
  const html = await readFile(new URL("index.html", publicDir), "utf8");
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const { createHash } = await import("node:crypto");
  const hash = `'sha256-${createHash("sha256").update(inline).digest("base64")}'`;
  const policy = Object.fromEntries(sourceHeaders.find(([path]) => path === "/")[1])["content-security-policy"];
  await context.route(origin + "/", (route) => route.fulfill({
    contentType: types.html,
    headers: { "content-security-policy": policy.replace(` ${hash}`, "") },
    body: html,
  }));
  await open(page);
  await mainDone(page);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator(".hero")).toHaveCSS("background-color", /rgb\((16, 27, 36|8, 16, 22)\)/);
});

test.describe("repeat visits", () => {
  test.use({ serviceWorkers: "allow" });

  test("paints a repeat visit from the cached page without the network", async ({ context, page }) => {
    await useFixtures(context);
    await open(page);
    await mainDone(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(async () => {
      const cache = await caches.open("ip0-shell");
      const keys = (await cache.keys()).map((request) => new URL(request.url));
      const assets = [...document.querySelectorAll('link[href*="/assets/"], script[src*="/assets/"]')]
        .map(el => el.href || el.src);
      return keys.some(url => url.pathname === "/") && assets.length >= 7
        && assets.every(href => keys.some(key => key.href === href));
    })).toBe(true);
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("#boot")).toHaveCount(0);
    // Tapping the overview leaves #overseas in the address; reloading that must work the same way.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('#glance a[href="#overseas"]').click();
    await expect(page).toHaveURL(origin + "/#overseas");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("#boot")).toHaveCount(0);
  });

  test("one tap on 强制刷新 opens the newest release, and a failed one keeps the page", async ({ context, page }) => {
    await useFixtures(context);
    let version = "第一版";
    const original = await readFile(new URL("index.html", publicDir), "utf8");
    await context.route(origin + "/", (route) => version
      ? route.fulfill({ contentType: types.html, body: original.replace("出口 IP 检测</h1>", version + "</h1>") })
      : route.abort());
    const cachedPage = () => page.evaluate(async () => (await (await caches.open("ip0-shell")).match("/"))?.text() ?? "");
    await open(page);
    await mainDone(page);
    await expect.poll(cachedPage).toContain("第一版</h1>");
    await page.evaluate(() => sessionStorage.setItem("ip0:retry:ipwho.is", "1"));

    // An ordinary reload still opens the kept copy.
    version = "第二版";
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1")).toHaveText("第一版");
    await mainDone(page);
    await expect.poll(cachedPage).toContain("第二版</h1>");

    version = "第三版";
    const button = page.locator("#site-refresh");
    await expect(button).toHaveAccessibleName("强制刷新");
    await button.click();
    await expect(page.locator("h1")).toHaveText("第三版");
    await expect(page.locator("#site-refresh-status")).toHaveText("已强制刷新，现在是最新版。");
    expect(await page.evaluate(() => sessionStorage.getItem("ip0:retry:ipwho.is"))).toBe("1");
    await mainDone(page);

    version = null;
    await page.evaluate(() => { window.sameDocument = true; });
    await button.click();
    await expect(page.locator("#site-refresh-status")).toHaveText("没能下载到最新版，页面保持原样。请稍后再试。");
    await expect(button).not.toHaveAttribute("aria-disabled");
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => window.sameDocument)).toBe(true);
    await expect(page.locator("#overseas [data-ip]")).toHaveText("8.8.4.4");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("h1")).toHaveText("第三版");
  });
});

test("强制刷新 works without a Service Worker, ignores repeated taps and fits a phone", async ({ context, page }) => {
  const release = Promise.withResolvers();
  await useFixtures(context);
  let pages = 0;
  await context.route(origin + "/", async (route) => {
    pages += 1;
    if (pages === 2) await release.promise;
    await route.fallback();
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page);
  await mainDone(page);
  const button = page.locator("#site-refresh");
  await button.click();
  await expect(button).toHaveText("刷新中…");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await button.click({ force: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  release.resolve();
  await expect(page.locator("#site-refresh-status")).toHaveText("已强制刷新，现在是最新版。");
  await mainDone(page);
  expect(pages).toBe(3);
  // Offline it says so at once and leaves the page alone.
  await context.setOffline(true);
  await button.click();
  await expect(page.locator("#site-refresh-status")).toHaveText("设备当前离线，页面保持原样。联网后可以再试。");
  expect(pages).toBe(3);
});

test("discovery routes return real documents and the probe opts out of HTML injection", async ({ context, page }) => {
  await useFixtures(context);
  await open(page);
  const { robots, sitemap, llms, frame } = await page.evaluate(async () => {
    const read = async (path) => {
      const response = await fetch(path);
      return { status: response.status, type: response.headers.get("content-type"), body: await response.text(),
        cache: response.headers.get("cache-control"), indexing: response.headers.get("x-robots-tag") };
    };
    const [robots, sitemap, llms, frame] = await Promise.all(["/robots.txt", "/sitemap.xml", "/llms.txt", "/probe/"].map(read));
    return { robots, sitemap, llms, frame };
  });
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", origin + "/");
  expect(robots.type).toContain("text/plain");
  expect(robots.body).toContain("Sitemap: " + origin + "/sitemap.xml");
  expect(sitemap.type).toContain("application/xml");
  expect(sitemap.body).toContain("<loc>" + origin + "/</loc>");
  expect(llms.type).toContain("text/plain");
  expect(llms.body).toContain("静态 HTML 不包含访客的 IP 或实时检测结果");
  for (const result of [robots, sitemap, llms, frame]) expect(result.status).toBe(200);
  expect(frame.cache).toContain("no-transform");
  expect(frame.indexing).toBe("noindex");
});

test("latency detail text keeps accessible contrast in both themes", async ({ context, page }) => {
  await useFixtures(context);
  await open(page);
  await mainDone(page);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    const contrasts = await page.evaluate(() => {
      const chip = document.querySelector("#overseas .latency");
      const detail = chip.querySelector("small");
      // Force both relevant states deterministically, independent of machine speed.
      detail.textContent = "首次 4197 ms";
      function rgb(color) {
        return color.match(/\d+/g).map(Number);
      }
      function luminance(values) {
        return values.map((value) => value / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
          .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      }
      const original = chip.dataset.speed;
      const ratios = ["fast", "medium", "slow"].map((speed) => {
        chip.dataset.speed = speed;
        const background = rgb(getComputedStyle(chip).backgroundColor);
        const style = getComputedStyle(detail);
        const foreground = rgb(style.color).map((value, index) => value * Number(style.opacity) + background[index] * (1 - Number(style.opacity)));
        const levels = [luminance(background), luminance(foreground)];
        return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
      });
      chip.dataset.speed = original;
      return ratios;
    });
    for (const contrast of contrasts) expect(contrast).toBeGreaterThanOrEqual(4.5);
  }
});

test("only the two native speed cards remain, with no provider traffic on expansion", async ({ context, page }) => {
  const hits = await useFixtures(context);
  await page.setViewportSize({ width: 320, height: 600 });
  await open(page);
  await mainDone(page);
  const cards = page.locator(".speed-card");
  await expect(cards).toHaveCount(2);
  await expect(page.locator(".speed-card[open]")).toHaveCount(0);
  for (const summary of await cards.locator("summary").all()) await summary.click();
  await expect(page.locator(".speed-card[open]")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(hits("speed.cloudflare.com/__down")).toBe(0);
  expect(hits("locate.measurementlab.net/v2/nearest/ndt/ndt7")).toBe(0);
  expect(hits("openspeedtest.com/speedtest")).toBe(0);
  expect(hits("openspeedtest.com/")).toBe(0);
  expect(hits("ip0.hackx64.eu.org/vendor/cloudflare-speedtest-1.17.0/speedtest.js")).toBe(0);

  const mlab = page.locator('[data-speed-engine="ndt7"]');
  await mlab.locator("[data-speed-start]").evaluate(button => button.click());
  await expect(mlab.locator("[data-speed-status]")).toHaveText("阅读数据说明后，可同意并开始。");
  expect(hits("ip0.hackx64.eu.org/vendor/ndt7-0.1.5/ip0-worker-v7.js")).toBe(0);
  await expect(page.locator('[data-speed-engine="librespeed"], [data-speed-engine="ookla"]')).toHaveCount(0);
  await expect(page.locator('[href*="openspeedtest.com"], #ookla-speed-card')).toHaveCount(0);
  await expect(page.locator(".speed-tests iframe")).toHaveCount(0);
});

test("the speed module loads only when a speed card is first opened", async ({ context, page }) => {
  await useFixtures(context);
  let speedRequests = 0;
  page.on("request", (request) => { if (/\/assets\/speed\.[0-9a-f]{10}\.js$/.test(new URL(request.url()).pathname)) speedRequests++; });
  await open(page);
  await mainDone(page);
  const speedAsset = () => speedRequests;
  expect(speedAsset()).toBe(0);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await expect(card.locator("[data-speed-start]")).toBeDisabled();
  await card.locator("summary").click();
  await expect(card.locator("[data-speed-start]")).toBeEnabled();
  expect(speedAsset()).toBe(1);
  await card.locator("summary").click();
  await page.locator('[data-speed-engine="ndt7"] summary').click();
  expect(speedAsset()).toBe(1);
});

// A Cloudflare bundle stand-in whose summary and points the test controls.
function fakeCloudflare(summary, points) {
  return `export default class {
    constructor() {}
    play() {
      const results = {
        getSummary: () => (${JSON.stringify(summary)}),
        getDownloadBandwidthPoints: () => ${JSON.stringify(points)},
        getUnloadedLatencyPoints: () => [],
      };
      this.results = results;
      window.fixtureSpeed = {
        phase: (id, type) => this.onPhaseChange({ measurementId: id, measurement: { type } }),
        sample: () => this.onResultsChange(),
        finish: () => this.onFinish(results),
      };
      window.fixtureSpeed.phase(1, "download");
    }
    pause() { window.fixtureSpeedPaused = true; }
  }`;
}

test("a fast line without latency under load still completes, and too-short requests stay off the trace", async ({ context, page }) => {
  await useFixtures(context);
  // Above roughly 300 Mbps no transfer lasts 250 ms, so the SDK reports no loaded latency.
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: fakeCloudflare({ download: 940e6, upload: 480e6, latency: 4, jitter: 1, downLoadedLatency: 0, upLoadedLatency: null },
      [{ bps: 900e6, duration: 90 }, { bps: 1663e6, duration: 0.5 }, { bps: 920e6, duration: 85 }]),
  }));
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await page.waitForFunction(() => window.fixtureSpeed);
  await page.evaluate(() => window.fixtureSpeed.sample());
  // The 0.5 ms request is dropped, as the SDK's own summary drops requests under 10 ms.
  await expect(card.locator(".speed-trace [data-sample]")).toHaveCount(2);
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect(card.locator("[data-speed-status]")).toHaveText("测试完成。线路较快，传输太短，未测到负载下延迟。");
  await expect(card.locator('[data-speed-value="download"]')).toHaveText("940");
  await expect(card.locator('[data-speed-value="downLoadedLatency"]')).toHaveText("—");
  await expect(card.locator("[data-speed-badge]")).not.toHaveText(/部分/);
});

test("hiding the page stops a running speed test", async ({ context, page }) => {
  await useFixtures(context);
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: fakeCloudflare({ download: 50e6 }, [{ bps: 50e6, duration: 200 }]),
  }));
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await expect(card.locator("[data-speed-stop]")).toBeVisible();
  // Wait until the engine is actually running, so stopping has to pause it.
  await page.waitForFunction(() => window.fixtureSpeed);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(card.locator("[data-speed-status]")).toHaveText("页面切到了后台，测速已停止。回到页面后可重新开始。");
  expect(await page.evaluate(() => window.fixtureSpeedPaused)).toBe(true);
  await expect(card.locator("[data-speed-start]")).toBeEnabled();
});

for (const colorScheme of ["light", "dark"]) test(`equal-speed samples keep a soft, distinct palette in ${colorScheme} at 320px`, async ({ context, page }) => {
  await useFixtures(context);
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `export default class {
      play() {
        const points = [];
        this.results = { getSummary: () => ({ download: 35600000 }), getDownloadBandwidthPoints: () => points };
        this.onPhaseChange({ measurementId: 1, measurement: { type: "download" } });
        window.pushEqualSamples = (count) => {
          points.push(...Array.from({ length: count }, () => ({ bps: 35600000 })));
          this.onResultsChange();
        };
      }
      pause() {}
    }`,
  }));
  await page.clock.install();
  await page.setViewportSize({ width: 320, height: 670 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme });
  await open(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await page.waitForFunction(() => window.pushEqualSamples);
  const bars = card.locator("[data-speed-trace] b[data-sample]");
  const colors = () => bars.evaluateAll(elements => elements.map(e => getComputedStyle(e).backgroundImage));
  const tones = () => bars.evaluateAll(elements => elements.map(e => [
    parseFloat(e.style.getPropertyValue("--sample-hue")),
    parseFloat(e.style.getPropertyValue("--sample-light")),
  ]));
  const push = async (count) => {
    await page.clock.fastForward(350);
    await page.evaluate(n => window.pushEqualSamples(n), count);
    await page.clock.runFor(45);
  };

  await push(14);
  await expect(bars).toHaveCount(14);
  const first = await colors();
  const all = [...first];
  const allTones = await tones();
  for (let count = 15; count <= 25; count++) {
    await push(1);
    const next = await colors();
    expect(next.slice(0, -1)).toEqual(all.slice(-(14 - 1)));
    expect(new Set(next).size).toBe(14);
    expect(await bars.last().evaluate(e => e.style.getPropertyValue("--speed-sample")))
      .toBe(await bars.first().evaluate(e => e.style.getPropertyValue("--speed-sample")));
    all.push(next.at(-1));
    allTones.push((await tones()).at(-1));
  }
  expect(new Set(all.slice(0, 24)).size).toBe(24);
  expect(all[24]).toBe(all[0]);
  expect(all).not.toContain("none");

  for (const [index, [hue, light]] of allTones.entries()) {
    expect(hue).toBeGreaterThanOrEqual(176);
    expect(hue).toBeLessThanOrEqual(246);
    if (index === 0) continue;
    expect(Math.abs(hue - allTones[index - 1][0])).toBeLessThanOrEqual(9.2);
    expect(Math.abs(light - allTones[index - 1][1])).toBeLessThanOrEqual(1.7);
  }
  await expect(bars.last()).toHaveAttribute("data-latest", "");
  await expect(bars.last()).toHaveCSS("opacity", "1");
  await expect(bars.first()).toHaveCSS("opacity", "0.8");
  const bubble = card.locator(".speed-sample-bubble");
  await expect(bubble).toHaveText("35.6 Mbps");
  const styles = await card.locator("[data-speed-trace]").evaluate(e => {
    const latest = e.querySelector("b[data-latest]");
    const burst = e.querySelector(".speed-sample-burst");
    const tint = getComputedStyle(latest).getPropertyValue("--sample-tint");
    return {
      tint: tint.trim(),
      bubbleTint: getComputedStyle(burst).getPropertyValue("--sample-tint").trim(),
      latestTone: latest.dataset.tone,
      bubbleTone: burst.dataset.tone,
    };
  });
  expect(styles.tint).toBeTruthy();
  expect(styles.bubbleTint).toBe(styles.tint);
  expect(styles.bubbleTone).toBe(styles.latestTone);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("Cloudflare uses bounded SDK config, no result reporting, and stop prevents stale changes", async ({ context, page }) => {
  await useFixtures(context);
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `export default class {
      constructor(config) { window.fixtureSpeed = { config, stopped: false }; }
      play() {
        this.points = [];
        this.latencies = [];
        this.results = {
          getSummary: () => ({download: 35600000, upload: 10100000, latency: 10, jitter: 2, downLoadedLatency: 20, upLoadedLatency: 30}),
          getDownloadBandwidthPoints: () => this.points,
          getUnloadedLatencyPoints: () => this.latencies,
        };
        window.fixtureSpeed.phase = (id, type) => this.onPhaseChange({measurementId: id, measurement: {type}});
        const real = this.results;
        window.fixtureSpeed.sample = (provisional = false) => {
          if (!provisional) this.points.push({bps: 35600000});
          this.results = provisional ? {getSummary: () => ({download: 0, latency: 20, jitter: 0, downLoadedLatency: 0})} : real;
          this.onResultsChange({type:"download"});
        };
        window.fixtureSpeed.latency = (...samples) => { this.latencies.push(...samples); this.results = {...real, getSummary: () => ({latency: 12.74})}; this.onResultsChange(); };
        window.fixtureSpeed.finish = () => this.onFinish(this.results);
        window.fixtureSpeed.fail = () => this.onFinish({raw:{error:"Test exceeded abortTestDuration"}, getSummary: () => ({latency: 38})});
        window.fixtureSpeed.phase(0, "latency");
      }
      pause() { window.fixtureSpeed.stopped = true; }
    }`,
  }));
  await page.clock.install();
  await page.setViewportSize({ width: 320, height: 670 });
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await expect(card.locator("[data-speed-status]")).toContainText("正在测空载延迟");
  const config = await page.evaluate(() => window.fixtureSpeed.config);
  expect(config).toMatchObject({ autoStart: false, logAimApiUrl: null, logMeasurementApiUrl: null });
  expect(config.measurements.reduce((sum, item) => sum + (item.bytes ?? 0) * (item.count ?? 0), 0)).toBe(60400000);
  const bar = card.getByRole("progressbar");
  const trace = card.locator("[data-speed-trace]");
  const burst = trace.locator(".speed-sample-burst");
  const bubble = burst.locator(".speed-sample-bubble");
  const dimensions = () => trace.evaluate(e => {
    const {left, right, height} = e.getBoundingClientRect();
    const latest = e.querySelector("[data-latest]").getBoundingClientRect();
    const overlay = e.querySelector(".speed-sample-burst");
    const tag = overlay.querySelector(".speed-sample-bubble").getBoundingClientRect();
    const indicatorX = parseFloat(getComputedStyle(overlay, "::after").left) + left;
    return {left, right, height, tagLeft: tag.left, tagRight: tag.right, indicatorX, barX: (latest.left + latest.right) / 2, scrollWidth: document.documentElement.scrollWidth };
  });
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  await expect(card).toHaveAttribute("data-speed-feed", "waiting");
  await expect(card.locator(".speed-trace [data-sample]")).toHaveCount(0);
  await expect(trace.locator("[data-tone]")).toHaveCount(0);
  await expect(bubble).toHaveCount(0);
  expect(await bar.locator(".speed-track-buffer").evaluate(e => getComputedStyle(e, "::after").animationName)).toBe("speed-shimmer");
  await expect(card.locator("[data-speed-wait]")).toBeEmpty();
  await page.clock.fastForward(6600);
  await expect(card.locator("[data-speed-wait]")).toContainText("延迟还在采样");
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  const chartHeight = (await trace.boundingBox()).height;
  await page.evaluate(() => window.fixtureSpeed.latency(12.74));
  await expect(bubble).toHaveText("12.7 ms");
  await expect(bubble).toHaveCSS("animation-name", "speed-sample-lift");
  const geometry = await dimensions();
  expect(geometry.height).toBe(chartHeight);
  expect(geometry.tagLeft).toBeGreaterThanOrEqual(geometry.left - 1);
  expect(geometry.scrollWidth).toBe(320);
  expect(Math.abs(geometry.indicatorX - geometry.barX)).toBeLessThan(1);
  const firstBurst = await burst.elementHandle();
  await firstBurst.evaluate(e => e.getAnimations({subtree:true}).forEach(animation => animation.pause()));
  await page.clock.fastForward(400);
  await page.evaluate(() => window.fixtureSpeed.latency(NaN, 0, -12));
  await page.clock.runFor(50);
  expect(await firstBurst.evaluate(e => e.isConnected)).toBe(true);
  for (const value of [13.8, 15.2]) {
    await page.clock.fastForward(310);
    await page.evaluate(sample => window.fixtureSpeed.latency(sample), value);
    await page.clock.runFor(35);
  }
  await expect(trace.locator("b[data-sample]")).toHaveCount(3);
  await expect(bubble).toHaveText("12.7 ms");
  expect(await firstBurst.evaluate(e => e.isConnected)).toBe(true);
  const sparkOpacity = await firstBurst.evaluate(e => {
    const animation = e.getAnimations({subtree:true}).find(a => a.animationName === "speed-sample-spark");
    animation.currentTime = 680;
    return Number(getComputedStyle(e, "::after").opacity);
  });
  expect(sparkOpacity).toBeGreaterThan(.75);
  await firstBurst.evaluate(e => e.querySelector(".speed-sample-bubble").getAnimations()[0].finish());
  await expect(bubble).toHaveText("15.2 ms");
  await expect(burst).toHaveCount(1);
  await bubble.evaluate(e => e.getAnimations()[0].finish());
  await expect(bubble).toHaveCount(0);
  await page.evaluate(() => window.fixtureSpeed.phase(1, "download"));
  await expect(bubble).toHaveCount(0);
  await page.clock.fastForward(400);
  await expect(card.locator("[data-speed-wait]")).toBeEmpty();
  await expect(card.locator('[data-speed-step="download"]')).toHaveAttribute("aria-current", "step");
  await expect(bar).toHaveAttribute("aria-valuenow", "33");
  await page.evaluate(() => window.fixtureSpeed.sample(true));
  await expect(card.locator("[data-speed-value=jitter]")).toHaveText("0");
  await expect(card.locator("[data-speed-value=download]")).toHaveText("—");
  await expect(card.locator("[data-speed-value=downLoadedLatency]")).toHaveText("—");
  await page.clock.fastForward(400);
  await page.evaluate(() => window.fixtureSpeed.sample());
  await expect(card.locator("[data-speed-value=download]")).toHaveText("35.6");
  const chartWidths = await trace.evaluate(e => [e.getBoundingClientRect().width, e.closest(".speed-signal").getBoundingClientRect().width]);
  expect(chartWidths[0]).toBeGreaterThan(chartWidths[1] * .95);
  await expect(trace.locator("[data-sample]")).toHaveCount(1);
  await expect(trace.locator("[data-sample]")).toHaveAttribute("data-tone", "3");
  await expect(trace.locator("b[data-tone]")).toHaveCount(1);
  await expect(bubble).toHaveText("35.6 Mbps");
  await expect(card).toHaveAttribute("data-speed-feed", "live");
  await expect(bar).toHaveAttribute("aria-valuenow", "38");
  await page.clock.fastForward(400);
  await page.evaluate(() => window.fixtureSpeed.sample());
  const samples = trace.locator("[data-sample]");
  await expect(samples.nth(1)).toHaveAttribute("data-tone", "4");
  expect(await samples.evaluateAll(elements => new Set(elements.map(e => getComputedStyle(e).backgroundImage)).size)).toBe(2);
  await expect(bar).toHaveAttribute("aria-valuenow", "41");
  await card.locator("[data-speed-stop]").click();
  expect(await page.evaluate(() => window.fixtureSpeed.stopped)).toBe(true);
  await expect(card).toHaveAttribute("data-speed-state", "stopped");
  await expect(bar).toHaveAttribute("aria-valuenow", "41");
  await expect(trace.locator("[data-sample], [data-tone]")).toHaveCount(0);
  await expect(bubble).toHaveCount(0);
  expect(await bar.locator(".speed-track-buffer").evaluate(e => getComputedStyle(e,"::after").animationName)).toBe("none");
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect(card.locator("[data-speed-value=download]")).toHaveText("—");
  await card.locator("[data-speed-start]").click();
  await expect(card.locator("[data-speed-status]")).toContainText("正在测空载延迟");
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect(card.locator("[data-speed-value=download]")).toHaveText("35.6");
  await expect(card.locator("[data-speed-status]")).toHaveText("测试完成");
  await expect(bar).toHaveAttribute("aria-valuenow", "100");
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await card.locator("[data-speed-start]").click();
  await expect(card).toHaveAttribute("data-speed-state", "running");
  await expect(card.locator("[data-speed-status]")).toContainText("正在测空载延迟");
  await expect(bar).toHaveCSS("height", "8px");
  await expect(bar.locator(".speed-track-fill")).toHaveCSS("transition-duration", "0s");
  await expect(trace.locator("b").first()).toHaveCSS("transition-duration", "0s");
  expect(await bar.locator(".speed-track-buffer").evaluate(e => getComputedStyle(e,"::after").animationName)).toBe("none");
  await page.evaluate(() => window.fixtureSpeed.latency(...Array.from({length: 17}, (_, i) => i + 10)));
  await expect(bubble).toHaveText("26 ms");
  await expect(bubble).toHaveCSS("animation-name", "none");
  await expect(burst).toHaveCount(1);
  await expect(trace.locator("b[data-sample]")).toHaveCount(14);
  const last = await dimensions();
  expect(last.tagRight).toBeLessThanOrEqual(last.right + 1);
  expect(last.scrollWidth).toBe(320);
  await page.setViewportSize({ width: 480, height: 670 });
  const resized = await dimensions();
  expect(resized.tagRight).toBeLessThanOrEqual(resized.right + 1);
  expect(resized.tagRight).toBeGreaterThan(last.tagRight);
  await page.evaluate(() => { window.fixtureSpeed.phase(5, "upload"); window.fixtureSpeed.fail(); });
  await expect(bubble).toHaveCount(0);
  await expect(card).toHaveAttribute("data-speed-state", "partial");
  await expect(bar).toHaveAttribute("aria-valuenow", "67");
});

test("shows a recovery action when the lazy speed module fails", async ({ context, page }) => {
  const hits = await useFixtures(context);
  let requests = 0;
  await context.route(url => /\/assets\/speed\.[0-9a-f]{10}\.js$/.test(url.pathname), route => {
    requests++;
    return requests === 1 ? route.fulfill({ status: 503, body: "load failed" }) : route.fallback();
  });
  await open(page);
  await mainDone(page);
  await page.evaluate(() => { window.fixtureDoc = true; });
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await expect(card.locator("[data-speed-status]")).toContainText("测速组件未能加载");
  await expect(card.locator("[data-speed-start]")).toBeDisabled();
  await card.getByRole("button", { name: "重试加载测速" }).click();
  await expect(card.locator("[data-speed-start]")).toBeEnabled();
  await expect(card.locator("[data-speed-retry]")).toBeHidden();
  expect(await page.evaluate(() => window.fixtureDoc)).toBe(true);
  expect(requests).toBe(2);
  expect(hits("speed.cloudflare.com/__down")).toBe(0);
});

test("a stalled speed module or SDK can be retried in place without starting late imports", async ({ context, page }) => {
  test.setTimeout(45000);
  const hits = await useFixtures(context);
  let controls = 0;
  let sdk = 0;
  const releaseControls = Promise.withResolvers();
  const releaseSdk = Promise.withResolvers();
  await context.route(url => /\/assets\/speed\.[0-9a-f]{10}\.js$/.test(url.pathname), async route => {
    if (++controls === 1) await releaseControls.promise;
    await route.fallback();
  });
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js*", async route => {
    if (++sdk === 1) await releaseSdk.promise;
    return route.fulfill({
      contentType: "text/javascript",
      body: fakeCloudflare({ download: 80e6, upload: 20e6, latency: 9, jitter: 1 }, [])
        .replace("play() {", "play() { window.fixturePlays = (window.fixturePlays || 0) + 1;"),
    });
  });
  try {
    await open(page);
    const card = page.locator('[data-speed-engine="cloudflare"]');
    await card.locator("summary").click();
    const start = card.locator("[data-speed-start]");
    const status = card.locator("[data-speed-status]");
    await expect(status).toContainText("测速组件加载超时", { timeout: 12000 });
    await expect(start).toBeDisabled();
    await card.locator("[data-speed-retry]").click();
    await expect(start).toBeEnabled();
    expect(hits("speed.cloudflare.com/__down")).toBe(0);
    releaseControls.resolve();
    await start.click();
    await expect(status).toContainText("测速引擎加载超时", { timeout: 12000 });
    await expect(start).toBeEnabled();
    await start.click();
    await page.waitForFunction(() => window.fixturePlays === 1);
    releaseSdk.resolve();
    await page.evaluate(() => window.fixtureSpeed.finish());
    await expect(status).toContainText("测试完成");
    expect(controls).toBe(2);
    expect(sdk).toBe(2);
    expect(await page.evaluate(() => window.fixturePlays)).toBe(1);
  } finally {
    releaseControls.resolve();
    releaseSdk.resolve();
  }
});

test("NDT7 keeps measured values when the run hits its time limit", async ({ context, page }) => {
  await useFixtures(context);
  // A download sample arrives, then the upload never finishes.
  await context.route("**/vendor/ndt7-0.1.5/ip0-worker-v7.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `onmessage = () => {
      postMessage({status:"正在测试下载…"});
      setTimeout(() => postMessage({sample:{direction:"download",mbps:42.5,elapsed:6}}), 50);
      setTimeout(() => postMessage({status:"正在测试上传…"}), 100);
      setTimeout(() => postMessage({sample:{direction:"upload",mbps:16.5,elapsed:1}}), 200);
    };`,
  }));
  await page.clock.install();
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="ndt7"]');
  await card.locator("summary").click();
  await card.getByRole("button", { name: "同意并开始测速" }).click();
  await page.clock.runFor(500);
  await expect(card.locator("[data-speed-value=download]")).toHaveText("42.5");
  // Dedicated Worker timers are not controlled by the page's mocked clock.
  // Wait for the sample before advancing the page timeout.
  await expect(card.locator("[data-speed-value=upload]")).toHaveText("16.5");
  await page.clock.runFor(55000);
  await expect(card.locator("[data-speed-status]")).toHaveText("已到测试时限，显示已取得的结果。");
  await expect(card.locator("[data-speed-value=download]")).toHaveText("42.5");
  await expect(card.locator("[data-speed-value=upload]")).toHaveText("16.5");
  await expect(card.locator("[data-speed-upload-note]")).toBeVisible();
});

test("NDT7 worker returns results after explicit consent", async ({ context, page }) => {
  const hits = await useFixtures(context);
  await context.addInitScript(() => {
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(url, ...args) {
        super(url, ...args);
        if (String(url).includes("ip0-worker-v7.js")) window.fixtureNdtWorker = this;
      }
    };
  });
  await context.route("**/vendor/ndt7-0.1.5/ip0-worker-v7.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `onmessage = ({ data }) => postMessage(data ?? {status:"正在选择 M-Lab 节点…"});`,
  }));
  const send = data => page.evaluate(message => window.fixtureNdtWorker.postMessage(message), data);
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="ndt7"]');
  await card.locator("summary").click();
  const start = card.getByRole("button", { name: "同意并开始测速" });
  await expect(start).toHaveAccessibleDescription(/M-Lab 会收集并公开本次的公网 IP 和测量结果/);
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  expect(hits("ip0.hackx64.eu.org/vendor/ndt7-0.1.5/ip0-worker-v7.js")).toBe(0);
  await start.evaluate(button => button.click());
  await expect(card.locator("[data-speed-status]")).toHaveText("阅读数据说明后，可同意并开始。");
  await start.click();
  const bar = card.getByRole("progressbar");
  await expect(card.locator('[data-speed-step="connect"]')).toHaveAttribute("aria-current", "step");
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  await send({ status: "正在测试下载…" });
  await expect(card.locator('[data-speed-step="download"]')).toHaveAttribute("aria-current", "step");
  await expect(bar).toHaveAttribute("aria-valuenow", "33");
  await send({ sample: { direction: "download", mbps: 12.3, elapsed: 6 } });
  await expect(card.locator("[data-speed-value=download]")).toHaveText("12.3");
  await expect(card.locator(".speed-sample-bubble")).toHaveText("12.3 Mbps");
  await expect(bar).toHaveAttribute("aria-valuenow", "53");
  await send({ status: "正在测试上传…" });
  await expect(card.locator('[data-speed-step="upload"]')).toHaveAttribute("aria-current", "step");
  await expect(bar).toHaveAttribute("aria-valuenow", "67");
  await send({ sample: { direction: "upload", mbps: 7.1, elapsed: 5 } });
  await expect(card.locator("[data-speed-value=upload]")).toHaveText("7.1");
  await expect(card.locator(".speed-sample-bubble")).toHaveText("7.1 Mbps");
  await expect(card.locator(".speed-sample-burst")).toHaveCount(1);
  await expect(bar).toHaveAttribute("aria-valuenow", "83");
  await send({ done: true, metrics: { download: 15.5, upload: 8 }, uploadSource: "client", partial: false });
  await expect(card.locator("[data-speed-value=upload]")).toHaveText("8");
  await expect(bar).toHaveAttribute("aria-valuenow", "100");
  await expect(card.locator("[data-speed-upload-note]")).toBeVisible();
  await expect(card.locator("[data-speed-status]")).toHaveText("测试完成");
});

test("WebRTC warns when its address is placed outside the proxy's country", async ({ context, page }) => {
  await useFixtures(context, ({ hostname, pathname }) => {
    if (hostname === "ipwho.is" && pathname === "/114.114.114.114") return json({ success: true, country: "中国", country_code: "CN", city: "南京" });
  }, "114.114.114.114");
  await open(page);
  await mainDone(page);
  await page.locator("#extra-panel summary").click();
  await page.locator("#enable-webrtc").click();
  const card = page.locator("#webrtc .address").first();
  await expect(card.locator("[data-geo-text]")).toHaveText("中国 南京");
  await expect(card.locator("[data-details]")).toHaveText(/^按归属地库，它在中国，海外出口却在美国：/);
  await expect(page.locator("#verdict-lines li").filter({ hasText: "WebRTC IPv4" })).toHaveAttribute("data-tone", "warn");
});

test("WebRTC reads the address from the candidate line when type and address are missing", async ({ context, page }) => {
  await useFixtures(context);
  // Firefox before 126 and Safari 14.0 expose only RTCIceCandidate.candidate.
  await context.addInitScript(() => {
    window.RTCPeerConnection = class extends EventTarget {
      close() {}
      createDataChannel() {}
      async createOffer() {}
      async setLocalDescription() {
        const line = "candidate:842163049 1 udp 1677729535 198.51.100.7 52734 typ srflx raddr 0.0.0.0 rport 0 generation 0";
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: { candidate: line } }));
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
      }
    };
  });
  await open(page);
  await mainDone(page);
  await page.locator("#extra-panel summary").click();
  await page.locator("#enable-webrtc").click();
  await expect(page.locator("#webrtc [data-ip]").first()).toHaveText("198.51.100.7");
  // Focus continues from the card instead of falling to <body> when the button disappears.
  await expect(page.locator("#webrtc-title")).toBeFocused();
});

test("diagnosis lines update in place and the refresh button gets its focus back", async ({ context, page }) => {
  const hits = await useFixtures(context);
  await open(page);
  await mainDone(page);
  const first = await page.locator("#verdict-lines li").first().elementHandle();
  const text = await first.textContent();
  // Content stays hidden, and unfocusable, until the loading screen has gone.
  await expect(page.locator("html")).not.toHaveClass(/booting/);
  await page.locator("#refresh").focus();
  await expect(page.locator("#refresh")).toBeFocused();
  await page.keyboard.press("Enter");
  // The first round used the early request; the second one asks again.
  await expect.poll(() => hits("uapis.cn/api/v1/network/myip")).toBe(2);
  await mainDone(page);
  // An unchanged line keeps its element, so a screen reader does not announce it again.
  expect(await first.evaluate((item) => item.isConnected)).toBe(true);
  expect(await first.textContent()).toBe(text);
  await expect(page.locator("#refresh")).toBeFocused();
});

test("Cloudflare speed test runs without Object.hasOwn and recovers from a failed engine download", async ({ context, page }) => {
  await useFixtures(context);
  // Chrome 87–92, Firefox 79–91 and Safari 14.1–15.3 lack Object.hasOwn.
  await context.addInitScript(() => { delete Object.hasOwn; });
  let bundleRequests = 0;
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js*", (route) => {
    bundleRequests++;
    if (bundleRequests === 1) return route.fulfill({ status: 503, body: "" });
    return route.fulfill({
      contentType: "text/javascript",
      body: fakeCloudflare({ download: 80e6, upload: 20e6, latency: 9, jitter: 1, downLoadedLatency: 30, upLoadedLatency: 40 }, [{ bps: 80e6, duration: 200 }])
        .replace("play() {", "play() { if (!Object.hasOwn({ a: 1 }, \"a\")) throw new Error(\"hasOwn\");"),
    });
  });
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await expect(card.locator("[data-speed-status]")).toHaveText("测速无法启动。请检查连接或更换浏览器后重试。");
  // A failed module load is cached by the browser; the retry asks for a fresh URL.
  await card.locator("[data-speed-start]").click();
  await page.waitForFunction(() => window.fixtureSpeed);
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect(card.locator("[data-speed-status]")).toHaveText("测试完成");
  expect(bundleRequests).toBe(2);
});

test("NDT7 explains an unsupported browser, and its estimate note and wording follow the result", async ({ context, page }) => {
  await useFixtures(context);
  let mode = "unsupported";
  await context.route("**/vendor/ndt7-0.1.5/ip0-worker-v7.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: mode === "unsupported"
      ? `onmessage = () => postMessage({ done: true, unsupported: true, metrics: {}, partial: true });`
      : mode === "dropped"
        ? `onmessage = () => postMessage({ done: true, metrics: { download: 30, upload: 9 }, uploadSource: "server", partial: true });`
        : `onmessage = () => { postMessage({status:"正在测试上传…"}); setTimeout(() => postMessage({sample:{direction:"upload",mbps:7,elapsed:3}}), 50); };`,
  }));
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="ndt7"]');
  await card.locator("summary").click();
  const start = card.getByRole("button", { name: "同意并开始测速" });
  await start.click();
  await expect(card.locator("[data-speed-status]")).toHaveText("当前浏览器无法运行 M-Lab 测速（需要 Safari 15.5 或更新版本）。请升级，或改用 Chrome、Edge、Firefox。");

  mode = "dropped";
  await start.click();
  await expect(card.locator("[data-speed-status]")).toHaveText("测试中途有连接断开，显示的是断开前的读数。");
  await expect(card.locator("[data-speed-value=upload]")).toHaveText("9");

  mode = "uploading";
  await start.focus();
  await page.keyboard.press("Enter");
  // Starting disables the focused button; focus moves to the stop button.
  await expect(card.locator("[data-speed-stop]")).toBeFocused();
  await expect(card.locator("[data-speed-upload-note]")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(card.locator("[data-speed-status]")).toHaveText("已停止");
  await expect(card.locator("[data-speed-upload-note]")).toBeHidden();
});

test("a single-address source rejects CIDR and special-use addresses cannot establish a public exit", async ({ context, page }) => {
  const hits = await useFixtures(context, ({ hostname }) => {
    if (hostname === "api.ipify.org") return json({ ip: "45.76.10.0/24" });
    if (hostname === "api-ipv4.ip.sb" || hostname === "uapis.cn") return json({ ip: "198.18.0.7" });
  });
  await open(page);
  await mainDone(page);
  expect(hits("api-ipv4.ip.sb/jsonip")).toBeGreaterThan(0);
  await expect(page.locator("#overseas [data-ip]")).toHaveText("198.18.0.7");
  await expect(page.locator("#verdict-lines")).toContainText("无法判断公网出口");
  await expect(page.locator("#route-summary")).toHaveAttribute("data-route", "unknown");
  await expect(page.locator("#google [data-details]")).not.toContainText("出口");
  expect(hits("ipwho.is/198.18.0.7")).toBe(0);
});

test("reports the first IPv6 candidate, looks up its place only once enabled and wraps long addresses", async ({ context, page }) => {
  const long = "2606:4700:abcd:1234:5678:90ab:cdef:1234";
  const hits = await useFixtures(context, ({ hostname, pathname }) => hostname === "ipwho.is" && decodeURIComponent(pathname) === "/" + long
    ? json({ success: true, country: "中国", country_code: "CN" }) : undefined);
  const lookups = () => hits("ipwho.is/" + encodeURIComponent(long)) + hits("ipwho.is/" + long);
  await page.addInitScript((address) => {
    let connections = 0;
    window.RTCPeerConnection = class extends EventTarget {
      constructor() { super(); this.index = ++connections; }
      close() {}
      createDataChannel() {}
      async createOffer() { return {}; }
      async setLocalDescription() {
        if (this.index === 1) this.dispatchEvent(Object.assign(new Event("icecandidate"), {
          candidate: { type: "srflx", address },
        }));
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
      }
    };
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.execCommand = () => false;
  }, long);
  await open(page);
  await mainDone(page);
  await page.locator("#extra-panel summary").click();
  expect(lookups()).toBe(0);
  await page.locator("#enable-webrtc").click();
  await expect(page.locator("#webrtc [data-ip]").last()).toHaveText(long);
  await expect(page.locator("#webrtc [data-flag]").last()).toHaveText("🇨🇳");
  await expect(page.locator("#verdict-lines")).toContainText(long);
  expect(lookups()).toBe(1);
  // The fixture's IPv6 exits are documentation addresses, so there is nothing to compare this one with.
  await expect(page.locator("#webrtc [data-details]").last()).toHaveText("缺少可比的公网出口");
  for (const width of [320, 360, 375, 390]) {
    await page.setViewportSize({ width, height: 820 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.locator("#copy-safe").click();
  const safe = await page.locator("#copy-report").inputValue();
  expect(safe).toContain("脱敏");
  expect(safe).not.toMatch(/2606:|2001:|(?:\d+\.){3}\d+|美国|Example|\.org| ms/);
  const alias = safe.match(/WebRTC IPv6：(地址\d+)/)[1];
  expect(safe).toContain("WebRTC IPv6 STUN 回显 " + alias);
  await page.locator("#copy-all").click();
  await expect(page.locator("#copy-report")).toHaveValue(new RegExp(long));
});

test("a stalled local analytics script cannot block diagnosis or lose the measurement event", async ({ context, page }) => {
  const hits = await useFixtures(context);
  const gate = Promise.withResolvers();
  await context.route(/\/assets\/analytics\.[a-f0-9]+\.js$/, async route => {
    await gate.promise;
    await route.fallback();
  });
  try {
    await page.goto(origin + "/", { waitUntil: "commit" });
    await mainDone(page);
    await expect(page.locator("#boot")).toHaveCount(0);
    await expect(page.locator("#route-summary")).toHaveAttribute("data-route", "different");
    await page.waitForFunction(() => window.ip0MeasurementsDone);
    expect(hits(analyticsPath)).toBe(0);
  } finally { gate.resolve(); }
  await expect.poll(() => hits(analyticsPath)).toBe(1);
});

test("request failures cannot be explained away as a fast Cloudflare line", async ({ context, page }) => {
  await useFixtures(context);
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", route => route.fulfill({
    contentType: "text/javascript",
    body: fakeCloudflare({ download: 2e6, upload: 2e6, latency: 4, jitter: 1 },
      [{ bps: 2e6, duration: 400 }]).replace("this.onFinish(results)", '(this.onError("503"), this.onFinish(results))'),
  }));
  await open(page);
  await mainDone(page);
  const card = page.locator('[data-speed-engine="cloudflare"]');
  await card.locator("summary").click();
  await card.locator("[data-speed-start]").click();
  await page.waitForFunction(() => window.fixtureSpeed);
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect(card.locator("[data-speed-status]")).toHaveText(/部分请求失败/);
  await expect(card.locator('[data-speed-value="download"]')).toHaveText("2");
  await expect(card.locator("[data-speed-badge]")).toContainText("部分");
});

test("domestic IPv4 falls back to DNSPod when uapis.cn fails and ipip.net withholds CORS", async ({ context, page }) => {
  await useFixtures(context, ({ hostname }) => {
    if (hostname === "uapis.cn") return unavailable;
    if (hostname === "ipv4.ddnspod.com") return txt("45.76.10.20\n");
    if (hostname === "myip.ipip.net") return { ...json({ data: { ip: "2001:db8::1", location: ["美国"] } }), headers: {} };
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#domestic [data-ip]")).toHaveText("45.76.10.20");
  await expect(page.locator("#domestic [data-source]")).toHaveText("ipv4.ddnspod.com");
  await expect(page.locator("#domestic [data-status]")).toHaveText("备用端点取得 IP");
});

test("a Hong Kong exit gets its own flag and the diagnosis names both places", async ({ context, page }) => {
  await useFixtures(context, ({ hostname, pathname }) => {
    if (hostname === "uapis.cn") return json({ ip: "45.76.10.20", region: "中国 香港 香港", isp: "Example" });
    if (hostname === "ipwho.is" && pathname === "/8.8.4.4") return json({ success: true, country: "日本", country_code: "JP" });
  });
  await open(page);
  await mainDone(page);
  await expect(page.locator("#domestic [data-flag]")).toHaveText("🇭🇰");
  const lines = page.locator("#verdict-lines li");
  await expect(lines.nth(1)).toHaveText("按归属地库，国内出口在中国香港，海外出口在日本");
  await expect(lines.filter({ hasText: "与上次" })).toHaveCount(0);
});

test("a re-check compares with the results it replaced", async ({ context, page }) => {
  let ip = "8.8.4.4";
  await useFixtures(context, ({ hostname }) => (hostname === "api.ipify.org" ? json({ ip }) : undefined));
  await open(page);
  await mainDone(page);
  await expect(page.locator("#boot")).toHaveCount(0);
  const line = page.locator("#verdict-lines li").filter({ hasText: "与上次" });
  await page.locator("#refresh").click();
  await expect(line).toContainText("没有变化");
  await expect(line).toContainText("旧连接");
  ip = "8.8.8.8";
  await page.locator("#overseas .retry").click();
  await expect(line).toHaveText("与上次检测相比，海外 IPv4 由 8.8.4.4 变为 8.8.8.8");
  // Retrying another card compares that card only.
  await page.locator("#domestic .retry").click();
  await expect(line).toContainText("没有变化");
});

test("a speed test waits for the exit checks, and re-checks wait for the speed test", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const followUp = Promise.withResolvers();
  await useFixtures(context, async ({ hostname }, count) => {
    if (hostname === "api.ipify.org" && count === 2) {
      followUp.resolve();
      await release.promise;
    }
  });
  await context.route("**/vendor/cloudflare-speedtest-1.17.0/speedtest.js", (route) => route.fulfill({
    contentType: "text/javascript",
    body: fakeCloudflare({ download: 50e6, upload: 20e6, latency: 9, jitter: 1 }, [{ bps: 50e6, duration: 200 }]),
  }));
  await open(page);
  await followUp.promise;
  const card = page.locator('[data-speed-engine="cloudflare"]');
  try {
    await mainDone(page);
    await card.locator("summary").click();
    await card.locator("[data-speed-start]").click();
    await expect(card.locator("[data-speed-status]")).toHaveText("先等出口检测结束，以免互相影响…");
    await expect(page.locator("#refresh")).toBeDisabled();
    expect(await page.evaluate(() => "fixtureSpeed" in window)).toBe(false);
  } finally {
    release.resolve();
  }
  await page.waitForFunction(() => window.fixtureSpeed);
  await expect(page.locator("#refresh")).toBeDisabled();
  await expect(page.locator("#overseas .retry")).toBeDisabled();
  // Enabling WebRTC now only queues it.
  await page.locator("#extra-panel summary").click();
  await page.locator("#enable-webrtc").click();
  expect(await page.evaluate(() => window.fixtureStunRequests)).toEqual([]);
  await page.evaluate(() => window.fixtureSpeed.finish());
  await expect.poll(() => page.evaluate(() => window.fixtureStunRequests.length)).toBeGreaterThan(0);
  await expect(page.locator("#refresh")).toBeEnabled();
  await expect(page.locator("#overseas .retry")).toBeEnabled();
});

test("returning to an old page says how old the results are", async ({ context, page }) => {
  await useFixtures(context);
  const now = new Date("2026-11-23T00:00:00Z");
  await page.clock.setFixedTime(now);
  await open(page);
  await mainDone(page);
  const show = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.clock.setFixedTime(new Date(now.getTime() + 9 * 60_000));
  await show();
  await expect(page.locator("#summary")).not.toContainText("前的结果");
  for (const [minutes, text] of [[25, "这是 25 分钟前的结果"], [180, "这是 3 小时前的结果"]]) {
    await page.clock.setFixedTime(new Date(now.getTime() + minutes * 60_000));
    await show();
    await expect(page.locator("#summary")).toContainText(text);
  }
  await expect(page.locator("#summary")).toHaveText(/^检测完成(?:(?!前的结果).)*前的结果(?:(?!前的结果).)*$/);
});

test("checks again by itself when a page opened offline gets its connection back", async ({ context, page }) => {
  let online = false;
  await useFixtures(context, () => (online ? undefined : unavailable));
  await context.addInitScript(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => !!window.fixtureOnline }));
  await open(page);
  await expect(page.locator("#summary")).toContainText("设备当前离线");
  await expect(page.locator("#ipv6-count")).toHaveText("未检测到 IPv6");
  online = true;
  await page.evaluate(() => { window.fixtureOnline = true; window.dispatchEvent(new Event("online")); });
  await mainDone(page);
  await expect(page.locator("#overseas [data-ip]")).toHaveText("8.8.4.4");
});

test("the DNS exit check runs only when asked and warns about a resolver back home", async ({ context, page }) => {
  const names = [];
  const violations = [];
  page.on("console", (message) => { if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text()); });
  let blocked = false;
  await useFixtures(context, ({ hostname, pathname }) => {
    if (hostname === "bash.ws" || hostname.endsWith(".bash.ws")) {
      names.push(hostname + pathname);
      if (blocked) return unavailable;
      if (pathname === "/id") return txt("c079b8b0670a4f31\n");
      if (hostname !== "bash.ws") return txt("");
      return json([...["9.9.9.9", "9.9.9.10", "9.9.9.11", "2606:4700:4700:1234:5678:9abc:def0:1111"].map((ip) => ({ type: "dns", ip, country: "cn", asn: "AS4134 Example Telecom" })),
        { type: "dns", ip: "8.8.8.8", country: "us", asn: "AS15169 Google LLC" }]);
    }
    if (hostname === "uapis.cn") return json({ ip: "45.76.10.20", region: "中国 上海", isp: "Example" });
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await open(page);
  await mainDone(page);
  await page.locator("#extra-panel > summary").click();
  await expect(page.locator("#extra-count")).toHaveText(/已取得/);
  expect(names).toEqual([]);
  const button = page.locator("#run-dns");
  await button.click();
  // The conclusion stands next to the button, not only in the diagnosis far above it.
  await expect(page.locator("#dns-status")).toHaveText(/^测到 5 台 DNS 服务器。部分 DNS 服务器在中国，海外出口在美国：/);
  await expect(page.locator("#dns-status")).toHaveAttribute("data-state", "warn");
  await expect(page.locator("#dns-list li")).toHaveCount(2);
  await expect(page.locator("#dns-list li").first()).toContainText("中国 · Example Telecom · AS4134");
  await expect(page.locator("#dns-list li").first()).toContainText("9.9.9.9、9.9.9.10、9.9.9.11 等 4 台");
  await expect(page.locator("#verdict-lines")).toContainText("部分 DNS 服务器在中国，海外出口在美国");
  await expect(button).toBeFocused();
  expect(names[0]).toBe("bash.ws/id");
  expect(new Set(names.slice(1, 7).map((name) => name.split(".")[0])).size).toBe(6);
  expect(names.at(-1)).toBe("bash.ws/dnsleak/test/c079b8b0670a4f31");
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // A new round drops the answer without asking again.
  await page.locator("#refresh").click();
  await mainDone(page);
  await expect(page.locator("#dns-list li")).toHaveCount(0);
  await expect(page.locator("#dns-status")).toHaveText("出口已重新检测，DNS 需要再点一次");
  await expect(page.locator("#verdict-lines")).not.toContainText("DNS 服务器");
  expect(names.length).toBe(8);

  // Not getting an answer says nothing about a leak.
  blocked = true;
  await button.click();
  await expect(page.locator("#dns-status")).toHaveText("没有测到（bash.ws：HTTP 503）");
  await expect(page.locator("#verdict-lines")).not.toContainText("DNS 服务器");
  await expect(button).toBeEnabled();
});
