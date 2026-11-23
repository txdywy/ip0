import assert from "node:assert/strict";
import test from "node:test";
import {
  contains, countryCode, diagnose, readStun, reservedLabel, flagEmoji, formatPlace, getAddress, readGoogle, readGoogleWire, readIpapi, readIpwho, readText, readTrace,
  speedOf,
} from "../public/lib.js";

test("getAddress parses addresses and networks", () => {
  assert.deepEqual(getAddress("203.0.113.7"), { ip: "203.0.113.7", family: "IPv4" });
  assert.deepEqual(getAddress(" 2001:DB8::1 "), { ip: "2001:db8::1", family: "IPv6" });
  assert.deepEqual(getAddress("203.0.113.0/24"), { ip: "203.0.113.0/24", family: "IPv4", prefix: 24 });
  assert.equal(getAddress("2001:db8::/56").prefix, 56);
  for (const bad of ["256.1.1.1", "01.2.3.4", "1.2.3.0/33", "1.2.3.0/24/1", "::ffff:1.2.3.4", "abc", "", null]) {
    assert.equal(getAddress(bad), null, String(bad));
  }
});

test("contains checks subnet membership", () => {
  const v4 = getAddress("45.76.10.0/24");
  assert.ok(contains(v4, getAddress("45.76.10.20")));
  assert.ok(!contains(v4, getAddress("45.76.11.20")));
  const v6 = getAddress("2001:db8:12:3400::/56");
  assert.ok(contains(v6, getAddress("2001:db8:12:34ff::1")));
  assert.ok(!contains(v6, getAddress("2001:db8:12:3500::1")));
  assert.ok(!contains(v4, getAddress("2001:db8::1")));
  assert.ok(!contains(getAddress("45.76.10.20"), getAddress("45.76.10.20")));
});

test("Google readers extract the client subnet", () => {
  const json = { Answer: [{ data: "172.217.1.1" }, { data: "\"edns0-client-subnet 1.2.3.0/24\"" }] };
  assert.equal(readGoogle(json).ip, "1.2.3.0/24");
  assert.equal(readGoogle({}).ip, undefined);
  const noPrefix = { data: '"edns0-client-subnet 1.2.3.4"' };
  const zeroPrefix = { data: '"edns0-client-subnet 0.0.0.0/0"' };
  assert.equal(readGoogle({ Answer: [noPrefix, null, zeroPrefix] }).ip, undefined);
  assert.equal(readGoogle({ Answer: [zeroPrefix, ...json.Answer] }).ip, "1.2.3.0/24");
  const wire = new TextEncoder().encode("\u0000&edns0-client-subnet 2001:db8:1::/56\u0000");
  assert.equal(readGoogleWire(wire).ip, "2001:db8:1::/56");
  const noSubnet = new TextEncoder().encode("\u0000&edns0-client-subnet ::/0\u0000");
  assert.equal(readGoogleWire(noSubnet).ip, undefined);
});

test("country names map to flags", () => {
  const cases = {
    China: "CN", 中国: "CN", "United States": "US", 美国: "US", Germany: "DE", "Hong Kong": "HK",
    香港: "HK", "Timor-Leste": "TL", Singapore: "SG", 新加坡: "SG", Nowhere: "",
  };
  for (const [name, code] of Object.entries(cases)) assert.equal(countryCode(name), code, name);
  assert.equal(flagEmoji("cn"), "🇨🇳");
  assert.equal(flagEmoji("C"), "");
});

test("geo readers normalise both databases", () => {
  const who = readIpwho({ success: true, country: "美国", country_code: "US", region: "新泽西州", city: "皮斯卡特维", connection: { asn: 20473, org: "Vultr" } });
  assert.deepEqual(who, { code: "US", place: ["美国", "新泽西州", "皮斯卡特维"], network: ["Vultr", "AS20473"] });
  assert.throws(() => readIpwho({ success: false, message: "limit" }), /limit/);
  const api = readIpapi({ country: "China", region: "Shanghai", city: "Shanghai", company: { name: "China Telecom" }, asn: "AS4812 China Telecom (Group)" });
  assert.deepEqual(api, { code: "CN", place: ["China", "Shanghai", "Shanghai"], network: ["China Telecom", "AS4812"] });
  assert.equal(readIpapi({ asn: "AS1 Example" }).network[0], "Example");
  assert.equal(formatPlace(["中国", "上海市", "上海", ""]), "中国 上海市");
});

test("latency grades distinguish initial and follow-up samples", () => {
  assert.equal(speedOf(100), "fast");
  assert.equal(speedOf(300), "medium");
  assert.equal(speedOf(300, false), "fast");
  assert.equal(speedOf(2000, false), "slow");
});

test("plain-text and Cloudflare trace readers", () => {
  assert.deepEqual(readText(" 203.0.113.7\n"), { ip: "203.0.113.7" });
  const trace = "fl=1\nh=www.cloudflare.com\nip=2001:db8::1\ncolo=HKG\nloc=HK\nwarp=on\ngateway=off\n";
  assert.deepEqual(readTrace(trace), { ip: "2001:db8::1", extra: ["Cloudflare 节点 HKG", "WARP on", ""] });
  assert.equal(readTrace("").ip, undefined);
});

test("reserved ranges are named instead of looked up", () => {
  assert.equal(reservedLabel(getAddress("100.72.1.2")), "运营商级 NAT 地址（CGNAT）");
  assert.equal(reservedLabel(getAddress("198.18.0.7")), "基准测试网段，常见于代理软件的 fake-ip");
  assert.equal(reservedLabel(getAddress("fda3:e722:ac3::/56")), "内网地址（ULA）");
  assert.equal(reservedLabel(getAddress("192.168.1.0/24")), "内网地址");
  assert.equal(reservedLabel(getAddress("45.76.10.20")), "");
  assert.equal(reservedLabel(getAddress("2a09:bac1:7680::/56")), "");
  assert.equal(reservedLabel(getAddress("100.64.0.0/8")), "");
  assert.equal(reservedLabel(getAddress("192.0.2.0/25")), "文档示例地址");
  assert.equal(reservedLabel(getAddress("198.51.100.9")), "文档示例地址");
  assert.equal(reservedLabel(getAddress("203.0.113.8")), "文档示例地址");
  assert.equal(reservedLabel(getAddress("3fff::1")), "文档示例地址");
  assert.equal(reservedLabel(getAddress("::")), "未指定地址");
});

test("readStun keeps the row's address family", () => {
  assert.deepEqual(readStun("IPv4")(["2001:db8::1", "203.0.113.9"]), { ip: "203.0.113.9" });
  assert.throws(() => readStun("IPv6")(["203.0.113.9"]), /其他地址族/);
  assert.throws(() => readStun("IPv4")([]), /UDP/);
});

test("diagnose explains how traffic is split", () => {
  const row = (ip, code = "", extra = {}) => ({ state: "success", result: getAddress(ip), code, ...extra });
  const split = diagnose({
    domestic: row("114.88.12.34", "CN"),
    overseas: row("45.76.10.20", "JP"),
    google: row("45.76.10.0/24", "", { literal: true }),
    aws: row("45.76.10.20"),
    cloudflare: row("114.88.12.34"),
    webrtc: row("114.88.12.34"),
  });
  assert.deepEqual(split.map((line) => line.tone), ["ok", "ok", "ok", "info", "warn"]);
  assert.match(split[0].text, /分流生效/);
  assert.match(split[1].text, /8\.8\.8\.8/);
  assert.match(split[4].text, /泄露了国内出口/);

  const global = diagnose({ domestic: row("45.76.10.20", "JP"), overseas: row("45.76.10.20", "JP"), webrtc: { state: "error" } });
  assert.match(global[0].text, /全局代理/);
  assert.equal(global.at(-1).tone, "ok");

  const direct = diagnose({ domestic: row("114.88.12.34", "CN"), overseas: row("114.88.12.34", "CN"), google: { state: "error" } });
  assert.match(direct[0].text, /没有使用代理/);
  assert.match(direct[1].text, /可能无法访问 Google/);

  assert.match(diagnose({ domestic: { state: "loading" } })[0].text, /正在检测/);
  assert.match(diagnose({ domestic: { state: "error" }, overseas: row("45.76.10.20", "JP") })[0].text, /国内出口未测到/);
});
