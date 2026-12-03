import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { defaultLocale, locales, messages, pickLocale, setLocale, t } from "../public/i18n.js";

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8");
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const base = messages[defaultLocale];

test("every locale has the same keys and placeholders as zh-CN", () => {
  assert.deepEqual(locales.map(({ code }) => code).sort(), Object.keys(messages).sort());
  for (const { code } of locales) {
    assert.deepEqual(Object.keys(messages[code]).sort(), Object.keys(base).sort(), `${code} keys`);
    for (const [key, text] of Object.entries(base)) {
      assert.deepEqual(placeholders(messages[code][key]), placeholders(text), `${code} ${key} placeholders`);
      assert.ok(messages[code][key].trim() || key.endsWith(".sep"), `${code} ${key} is empty`);
    }
  }
});

test("every key used by the page and the scripts exists", () => {
  const html = read("index.html");
  const used = new Set([
    ...[...html.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)].map((match) => match[1]),
    ...[...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((match) => match[1].split(";").map((pair) => pair.split(":")[1].trim())),
  ]);
  const scripts = readdirSync(new URL("../public/", import.meta.url)).filter((name) => name.endsWith(".js"));
  for (const name of scripts) {
    for (const match of read(name).matchAll(/\bt\("([a-z][\w.]*)"/g)) used.add(match[1]);
  }
  // Keys built at run time.
  for (const state of ["pending", "skipped", "failed", "changed", "matched"]) used.add(`sample.${state}`);
  for (const which of ["domestic", "overseas", "both"]) used.add(`diag.which.${which}`);
  for (const group of ["domestic", "overseas", "google", "aws", "cloudflare", "webrtc"]) used.add(`group.${group}`);
  for (const kind of ["private", "cgnat", "loopback", "linkLocal", "fakeIp", "documentation", "reserved", "multicast", "broadcast", "unspecified", "ula", "nat64", "discard", "benchmark"]) used.add(`reserved.${kind}`);
  for (const key of used) assert.ok(key in base, `missing message ${key}`);
});

test("translations stay in their own script", () => {
  for (const [key, text] of Object.entries(messages.en)) assert.doesNotMatch(text, /[㐀-鿿]/, `en ${key}`);
  // Simplified-only characters that should never appear in Traditional Chinese.
  for (const [key, text] of Object.entries(messages["zh-TW"])) assert.doesNotMatch(text, /[检测国网络这时页显务复制线连后误节点设备过统让还]/, `zh-TW ${key}`);
  for (const { code } of locales) {
    for (const key of Object.keys(base).filter((name) => name.startsWith("notes."))) {
      const tags = [...messages[code][key].matchAll(/<\/?([a-z]+)/g)].map((match) => match[1]);
      assert.ok(tags.every((tag) => tag === "code"), `${code} ${key} may only use <code>`);
    }
  }
});

test("t fills placeholders and falls back to zh-CN", () => {
  setLocale("en");
  assert.equal(t("status.checking", { s: "1.5" }), "Checking 1.5 s");
  assert.equal(t("no.such.key"), "no.such.key");
  setLocale("xx");
  assert.equal(t("refresh"), "重新检测");
  setLocale(defaultLocale);
});

// The inline script picks the language before any module loads; it must agree with pickLocale.
const inline = read("index.html").match(/\/\/ @locale-start([\s\S]*?)\/\/ @locale-end/)[1];
function inlineLocale({ query = "", stored = "", languages = [] }) {
  const window = {};
  vm.runInNewContext(inline, {
    window,
    location: { search: query ? `?lang=${query}` : "" },
    localStorage: { getItem: () => stored || null },
    navigator: { languages, language: languages[0] },
    document: { documentElement: {} },
    URLSearchParams,
    HTMLScriptElement: { prototype: { noModule: false } },
    Element: { prototype: { replaceChildren() {} } },
    BigInt,
  });
  return window.ip0Locale;
}

test("the inline script and pickLocale choose the same language", () => {
  const cases = [
    {}, { languages: ["zh-CN"] }, { languages: ["zh"] }, { languages: ["zh-Hant-TW"] }, { languages: ["zh-HK"] },
    { languages: ["zh-TW", "en"] }, { languages: ["en-US"] }, { languages: ["ja-JP"] }, { languages: ["ko"] },
    { languages: ["de-DE", "fr"] }, { languages: ["de-DE", "ja"] }, { query: "ko", languages: ["en"] },
    { query: "xx", stored: "ja", languages: ["en"] }, { stored: "zh-TW", languages: ["zh-CN"] }, { stored: "bogus", languages: ["ko-KR"] },
  ];
  for (const input of cases) assert.equal(inlineLocale(input), pickLocale(input), JSON.stringify(input));
  assert.equal(pickLocale({ languages: ["zh-Hant"] }), "zh-TW");
  assert.equal(pickLocale({ languages: ["fr"] }), "en");
  assert.equal(pickLocale({}), "zh-CN");
});
