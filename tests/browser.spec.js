import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const origin = "https://ip0.hackx64.eu.org";
const publicDir = new URL("../public/", import.meta.url);
const files = new Map([
  ["/", "index.html"],
  ["/probe/", "probe/index.html"],
  ...["app.js", "lib.js", "endpoints.js", "probe-runner.js", "analytics.js", "style.css", "favicon.svg", "fonts/TwemojiCountryFlags.woff2"]
    .map((file) => ["/" + file, file]),
]);
const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css",
  svg: "image/svg+xml",
  woff2: "font/woff2",
};
const unavailable = { status: 503, body: "fixture unavailable" };
const json = (value) => ({ contentType: "application/json", body: JSON.stringify(value) });
const txt = (value) => ({ contentType: "text/plain", body: value });
const subnet = (value) => json({ Answer: [{ data: "edns0-client-subnet " + value }] });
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
  launchOptions: { args: ["--host-resolver-rules=MAP * ~NOTFOUND"] },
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

async function useFixtures(context, override = () => undefined) {
  const hits = new Map();
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const key = url.hostname + url.pathname;
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    if (url.origin === origin && files.has(url.pathname)) {
      const file = files.get(url.pathname);
      const headers = Object.fromEntries(sourceHeaders
        .filter(([path]) => path === "/*" || path === url.pathname)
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
  await expect.poll(() => hits(analyticsPath)).toBe(1);
});

test("completes and retries the main checks while a folded panel is still running", async ({ context, page }) => {
  const release = Promise.withResolvers();
  const trace = Promise.withResolvers();
  const hits = await useFixtures(context, async ({ hostname }) => {
    if (hostname === "1.1.1.1") {
      trace.resolve();
      await release.promise;
    }
  });
  await open(page);
  await trace.promise;
  try {
    await mainDone(page);
    await expect(page.locator("#extra-count")).toHaveText("检测中");
    await expect(page.locator("#refresh")).toBeEnabled();
    const next = page.waitForRequest((request) => new URL(request.url()).hostname === "uapis.cn");
    await page.locator("#refresh").click();
    await next;
    await mainDone(page);
    expect(hits("1.1.1.1/cdn-cgi/trace")).toBe(1);
  } finally {
    release.resolve();
  }
  await expect(page.locator("#extra-count")).toHaveText("3 / 6 已取得");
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
  await expect(page.locator("#extra-count")).toHaveText("3 / 6 已取得");
  await page.locator("#extra-panel summary").click();
  const rows = page.locator("#cloudflare .address");
  await expect(rows.first().locator("[data-ip]")).toHaveText("198.18.0.7");
  await expect(rows.first().locator("[data-latency]")).toHaveAttribute("title", /复测返回的地址已变化/);
  await expect(rows.nth(1).locator("[data-latency-value]")).toHaveText(/^复测 \d+ ms$/);
  expect(hits("1.1.1.1/cdn-cgi/trace")).toBe(2);
  expect(hits("[2606:4700:4700::1111]/cdn-cgi/trace")).toBe(2);
  await expect(page.locator('iframe[title="Cloudflare 探测"]')).toHaveCount(0);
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
  await expect(lines.first()).toHaveText("国内和海外网站使用不同出口");
  // The fixture's domestic IP 45.76.10.20 lies inside Google's 45.76.10.0/24.
  await expect(lines.filter({ hasText: "Google" })).toHaveText("Google 走了国内出口，可能无法访问 Google");
  await expect(page.locator("#extra-count")).toHaveText("3 / 6 已取得");
  await expect(lines.filter({ hasText: "WebRTC" })).toHaveText("WebRTC 没有拿到公网 IP，不会经 UDP 泄露");
  await expect(page.locator('#glance a[href="#overseas"] .glance-ip')).toHaveText("8.8.4.4");

  await page.locator("#copy-all").click();
  await expect(page.locator("#copy-all")).toHaveText("已复制");
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("【IPv4】");
  expect(report).toContain("海外：8.8.4.4");
  expect(report).toContain("【诊断】");
  await expect(page.locator("#copy-all")).toHaveText("复制结果", { timeout: 3000 });
});

test("shows the loading screen with real progress before styles and scripts arrive", async ({ context, page }) => {
  await useFixtures(context);
  const gate = Promise.withResolvers();
  await context.route(/\/(style\.css|app\.js)\?v=/, async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await page.goto(origin + "/", { waitUntil: "commit" });
  const boot = page.locator("#boot");
  await expect(boot).toBeVisible();
  await expect(page.locator("#boot-step")).toContainText("正在加载样式");
  await expect(page.locator("#boot-step")).toContainText("/ 5");
  await expect(page.locator("h1")).toBeHidden();
  gate.resolve();
  await expect(boot).toHaveCount(0);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/booting/);
  await mainDone(page);
});

test("offers a reload when a page file fails to load", async ({ context, page }) => {
  await useFixtures(context);
  await context.route(/\/style\.css\?v=/, (route) => route.abort());
  await page.goto(origin + "/", { waitUntil: "commit" });
  await expect(page.locator("#boot-step")).toHaveText("有文件没能加载下来");
  await expect(page.locator("#boot-reload")).toBeVisible();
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

// TEMP: preview screenshots and simulated slow-network first paint. Removed before merge.
for (const scheme of ["light", "dark"]) {
  test(`TEMP splash screenshot ${scheme}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 760 }, colorScheme: scheme });
    await useFixtures(context);
    const gate = Promise.withResolvers();
    await context.route(/\/(style\.css|app\.js)\?v=/, async (route) => { await gate.promise; await route.fallback(); });
    const page = await context.newPage();
    await page.goto(origin + "/", { waitUntil: "commit" });
    await page.waitForTimeout(1300);
    const shot = await page.screenshot({ type: "jpeg", quality: 55 });
    console.log(`SHOT-${scheme}:` + shot.toString("base64"));
    gate.resolve();
    await context.close();
  });
}

test("TEMP simulated slow network first paint, old vs new", async ({ browser }) => {
  for (const [name, html] of [["old", await readFile(new URL("old-index.html", import.meta.url))], ["new", await readFile(new URL("index.html", publicDir))]]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 760 } });
    await useFixtures(context);
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await context.route(/\/(style\.css|app\.js|lib\.js|endpoints\.js|probe-runner\.js)\?v=/, async (route) => { await delay(900); await route.fallback(); });
    await context.route(origin + "/", async (route) => {
      await delay(500);
      const policy = Object.fromEntries(sourceHeaders.find(([path]) => path === "/")[1])["content-security-policy"];
      await route.fulfill({ contentType: types.html, headers: { "content-security-policy": policy }, body: html });
    });
    const page = await context.newPage();
    const start = Date.now();
    await page.goto(origin + "/", { waitUntil: "commit" });
    await page.locator("#summary").filter({ hasText: /检测中|检测完成|正在检测/ }).or(page.locator("#summary-progress").filter({ hasText: "正在检测" })).first().waitFor({ state: "attached" });
    await expect(page.locator("h1")).toBeVisible({ timeout: 10000 });
    const ready = Date.now() - start;
    const fcp = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime);
    console.log(`TIMING ${name}: first paint ${Math.round(fcp)} ms, page usable ${ready} ms`);
    await context.close();
  }
});
