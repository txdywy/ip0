// Cross-browser and cross-device checks. playwright.config.js runs this file on desktop
// Chrome, Firefox and Safari, and on iPhone, iPad and Android phone profiles, in every
// interface language. Network requests never leave the test: the page and its files come
// from public/, and every probe gets a fixed answer.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { locales, messages } from "../public/i18n.js";

const origin = "https://ip0.hackx64.eu.org";
const publicDir = new URL("../public/", import.meta.url);
const types = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css", svg: "image/svg+xml", woff2: "font/woff2" };
const json = (value) => ({ contentType: "application/json", body: JSON.stringify(value) });
const text = (value) => ({ contentType: "text/plain", body: value });
const country = { "zh-CN": "美国", en: "United States", ja: "アメリカ合衆国" };

function reply(url) {
  switch (url.hostname) {
    case "uapis.cn": return json({ ip: "203.0.113.10", region: "中国 上海", isp: "电信" });
    case "myip.ipip.net": return json({ data: { ip: "203.0.113.10", location: ["中国", "上海"] } });
    case "api.ipify.org": return json({ ip: "198.51.100.20" });
    case "api6.ipify.org": return json({ ip: "2001:db8::20" });
    case "dns.google": return json({ Answer: [{ data: "edns0-client-subnet 198.51.100.0/24" }] });
    case "dns64.dns.google": return json({ Answer: [{ data: "edns0-client-subnet 2001:db8::/56" }] });
    case "checkip.amazonaws.com":
    case "checkip.global.api.aws": return text("198.51.100.20\n");
    case "1.1.1.1": return text("ip=198.51.100.20\ncolo=NRT\nwarp=off\n");
    case "[2606:4700:4700::1111]": return text("ip=2001:db8::20\ncolo=NRT\nwarp=off\n");
    case "ipwho.is": return json({ success: true, country: country[url.searchParams.get("lang")] ?? "United States", country_code: "US" });
    default: return null;
  }
}

async function serve(context) {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      const file = url.pathname === "/" ? "index.html" : url.pathname === "/probe/" ? "probe/index.html" : url.pathname.slice(1);
      try {
        await route.fulfill({ contentType: types[file.split(".").at(-1)] ?? "application/octet-stream", body: await readFile(new URL(file, publicDir)) });
      } catch {
        await route.fulfill({ status: 404, body: "" });
      }
      return;
    }
    const answer = reply(url);
    await route.fulfill(answer
      ? { status: 200, headers: { "access-control-allow-origin": "*" }, ...answer }
      : { status: 503, headers: { "access-control-allow-origin": "*" }, body: "" });
  });
}

// The page is ready once the loading screen is gone and the main checks have finished.
async function openReady(page, query = "") {
  await page.goto(`${origin}/${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).not.toHaveClass(/booting/, { timeout: 20000 });
  await expect(page.locator("#refresh")).toBeEnabled({ timeout: 30000 });
  await expect(page.locator("#verdict-lines li").first()).toBeVisible();
}

async function expectNoHorizontalScroll(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

// Firefox cannot route a service worker's own requests, so a registered worker would fetch
// the live site instead of these fixtures; the repeat-visit worker has its own tests.
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ context }) => {
  await serve(context);
});

for (const { code } of locales) {
  test(`renders the ${code} interface without overflow`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openReady(page, `?lang=${code}`);
    const m = messages[code];
    await expect(page.locator("html")).toHaveAttribute("lang", code);
    await expect(page).toHaveTitle(m.title);
    await expect(page.locator("h1")).toHaveText(m["hero.title"]);
    await expect(page.locator("#refresh")).toHaveText(m.refresh);
    await expect(page.locator("#lang")).toHaveValue(code);
    await expect(page.locator("#overseas [data-status]")).toHaveText(m["status.okIp"]);
    await expect(page.locator("#overseas [data-ip]")).toHaveText("198.51.100.20");
    await expect(page.locator("#verdict-lines li").first()).toHaveText(m["diag.different"]);
    await expectNoHorizontalScroll(page);
    // Panels open without spilling sideways either, including long IPv6 addresses.
    await page.locator("#ipv6-panel summary").click();
    await page.locator("#extra-panel summary").click();
    await expect(page.locator("#extra-count")).toContainText(m["count.received"].replace("{n}", "").trim());
    await expectNoHorizontalScroll(page);
    if (code === "en" || code === "ko") {
      const visible = await page.locator("main").innerText();
      expect(visible).not.toMatch(/[㐀-鿿]/);
    }
    expect(errors).toEqual([]);
  });
}

test("remembers a language chosen from the picker", async ({ page }) => {
  await openReady(page, "?lang=en");
  await Promise.all([page.waitForEvent("load"), page.locator("#lang").selectOption("ja")]);
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator("h1")).toHaveText(messages.ja["hero.title"]);
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
});

test.describe("browser language", () => {
  test.use({ locale: "zh-TW" });
  test("follows the browser's preferred language", async ({ page }) => {
    await openReady(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
    await expect(page.locator("h1")).toHaveText(messages["zh-TW"]["hero.title"]);
  });
});

test("controls are large enough to tap", async ({ page }) => {
  await openReady(page, "?lang=en");
  for (const selector of ["#lang", "#refresh", "#copy-all", "#domestic .retry", "#overseas [data-copy]"]) {
    const box = await page.locator(selector).boundingBox();
    expect(box, selector).not.toBeNull();
    expect(Math.min(box.width, box.height), selector).toBeGreaterThanOrEqual(24);
  }
});

test("explains an outdated browser instead of loading forever", async ({ page }) => {
  // Without replaceChildren the inline script treats the browser as too old for the modules.
  await page.addInitScript(() => delete Element.prototype.replaceChildren);
  await page.goto(`${origin}/?lang=en`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#boot-title")).toHaveText("This browser is too old");
  await expect(page.locator("#boot-step")).toContainText("Chrome");
});

test.describe("in-app browsers", () => {
  test.use({ userAgent: "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/78.0 Mobile Safari/537.36 MicroMessenger/8.0.40" });
  test("point WeChat users to a system browser when theirs is too old", async ({ page }) => {
    await page.addInitScript(() => delete Element.prototype.replaceChildren);
    await page.goto(`${origin}/?lang=zh-CN`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#boot-title")).toHaveText("当前浏览器版本过旧");
    await expect(page.locator("#boot-step")).toContainText("在浏览器打开");
  });
});
