import { googleWireQuery } from "../public/endpoints.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  contains, countryCode, countryLabel, countryOfDetails, diagnose, dnsLine, groupResolvers, readBashws, readStun, reservedLabel, flagEmoji, formatPlace, getAddress, readGoogle, readGoogleWire, readIpapi, readIpwho, readText, readTrace,
  networkDuration, speedOf,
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
  const json = { Status: 0, Answer: [{ type: 1, data: "172.217.1.1" }, { type: 16, data: "\"edns0-client-subnet 1.2.3.0/24\"" }] };
  assert.equal(readGoogle(json).ip, "1.2.3.0/24");
  assert.equal(readGoogle({}).ip, undefined);
  const noPrefix = { type: 16, data: '"edns0-client-subnet 1.2.3.4"' };
  const zeroPrefix = { type: 16, data: '"edns0-client-subnet 0.0.0.0/0"' };
  assert.equal(readGoogle({ Status: 0, Answer: [noPrefix, null, zeroPrefix] }).ip, undefined);
  assert.equal(readGoogle({ Status: 0, Answer: [zeroPrefix, ...json.Answer] }).ip, "1.2.3.0/24");
  assert.equal(readGoogle({ ...json, Status: 2 }).ip, undefined);
  assert.equal(readGoogle({ ...json, TC: true }).ip, undefined);
  assert.equal(readGoogle({ Status: 0, Answer: [{ ...json.Answer[1], type: 1 }] }).ip, undefined);
  const question = Buffer.from(googleWireQuery, "base64");
  question[2] = 0x81;
  question[7] = 1;
  const packet = text => Buffer.concat([question, Buffer.from([192, 12, 0, 16, 0, 1, 0, 0, 0, 5, 0, text.length + 1, text.length]), Buffer.from(text)]);
  const wire = packet("edns0-client-subnet 2001:db8:1::/56");
  assert.equal(readGoogleWire(wire).ip, "2001:db8:1::/56");
  assert.equal(readGoogleWire(packet("edns0-client-subnet ::/0")).ip, undefined);
  assert.equal(readGoogleWire(packet("edns0-client-subnet 1.2.3.0/24oops")).ip, undefined);
  assert.equal(readGoogleWire(Buffer.from("<p>edns0-client-subnet 2001:db8:ffff::/48oops</p>")).ip, undefined);
  for (const [offset, value] of [[3, 2], [2, 0x83], [12, 255], [question.length + 1, question.length], [question.length + 3, 1]]) {
    const broken = Buffer.from(wire);
    broken[offset] = value;
    assert.equal(readGoogleWire(broken).ip, undefined);
  }
  for (let cut = 0; cut < wire.length; cut++) assert.equal(readGoogleWire(wire.subarray(0, cut)).ip, undefined);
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
  assert.equal(readIpwho({ success: true, country: "美国", city: "凱恩鎮區 (愛荷華州波特瓦特米縣)" }).place[2], "凱恩鎮區");
  assert.throws(() => readIpwho({ success: false, message: "limit" }), /limit/);
  const api = readIpapi({ country: "China", region: "Shanghai", city: "Shanghai", company: { name: "China Telecom" }, asn: "AS4812 China Telecom (Group)" });
  assert.deepEqual(api, { code: "CN", place: ["China", "Shanghai", "Shanghai"], network: ["China Telecom", "AS4812"] });
  assert.equal(readIpapi({ asn: "AS1 Example" }).network[0], "Example");
  assert.deepEqual(readIpapi({
    company: { name: "Google LLC" },
    asn: { asn: 15169, org: "Google LLC" },
    location: { country: "United States", country_code: "us", state: "California", city: "Mountain View" },
  }), { code: "US", place: ["United States", "California", "Mountain View"], network: ["Google LLC", "AS15169"] });
  assert.deepEqual(readIpapi({ asn: { asn: 4812, org: "China Telecom" } }).network, ["China Telecom", "AS4812"]);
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
  assert.deepEqual(readTrace(trace), { ip: "2001:db8::1", extra: ["Cloudflare 节点 HKG", "WARP on", "Zero Trust 网关关闭"] });
  assert.equal(readTrace("").ip, undefined);
  assert.deepEqual(readTrace("warp=off").extra, ["", "WARP 关闭", "Zero Trust 网关未知"]);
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

test("diagnose compares observed exits and reports WebRTC by address family", () => {
  const row = (ip, extra = {}) => ({ state: "success", result: getAddress(ip), ...extra });
  const domestic = row("45.76.10.21");
  const overseas = row("45.76.10.20");
  const error = { state: "error" };
  const split = diagnose({
    domestic,
    overseas,
    google: row("45.76.10.0/24", { literalHost: "8.8.4.4" }),
    aws: overseas,
    webrtc: domestic,
  });
  assert.match(split[0].text, /不同出口/);
  assert.match(split[1].text, /国内、海外出口落在 Google DNS 回显网段内.*8\.8\.4\.4/);
  assert.match(split[2].text, /AWS 与海外检测使用同一个出口/);
  assert.match(split[3].text, /与国内检测出口一致/);
  assert.equal(split[3].tone, "warn");

  const ipv6 = row("2606:4700::1");
  const unverified = diagnose({ domestic: overseas, overseas, webrtc: error }, { webrtc: ipv6 });
  assert.match(unverified[0].text, /同一个出口/);
  assert.deepEqual(unverified.slice(1), [
    { tone: "info", text: "WebRTC IPv4 未验证：未取得 STUN 回显" },
    { tone: "info", text: "WebRTC IPv6 STUN 回显 2606:4700::1，缺少可比的公网出口", webrtc: "IPv6", note: "缺少可比的公网出口" },
  ]);

  const direct = diagnose({ domestic, overseas: domestic, webrtc: domestic });
  assert.match(direct[1].text, /与国内、海外检测出口一致/);
  assert.match(diagnose({ domestic, overseas: error, google: row("8.8.8.0/24") })[1].text,
    /^国内出口未落在 Google DNS 回显网段内$/);
  assert.match(diagnose({ domestic: { state: "loading" } })[0].text, /正在检测/);
});

test("a WebRTC address is judged by what the page's own exits say", () => {
  const row = (ip, country) => ({ state: "success", result: getAddress(ip), country });
  const error = { state: "error" };
  const [home, home2, away, away2] = ["114.114.114.114", "114.114.115.115", "8.8.8.8", "8.8.4.4"];
  const judge = (domestic, overseas, webrtc, family = "IPv4") => {
    const rows = { domestic, overseas, webrtc: row(webrtc) };
    return (family === "IPv4" ? diagnose(rows) : diagnose({}, rows)).at(-1);
  };
  const split = judge(row(home, "CN"), row(away, "US"), home);
  assert.equal(split.tone, "warn");
  assert.match(split.text, /与国内检测出口一致，与海外出口不同：海外网站可以/);
  // One carrier with several exits: nothing is hidden, so nothing leaks.
  assert.equal(judge(row(home, "CN"), row(home2, "CN"), home).tone, "info");
  assert.equal(judge(row(home, "CN"), row(home, "CN"), home2).tone, "info");
  // Everything leaves through one exit abroad, but WebRTC does not.
  const global = judge(row(away, "US"), row(away, "US"), home);
  assert.equal(global.tone, "warn");
  assert.match(global.note, /均不同。如果这是你的本地宽带地址/);
  assert.equal(judge(row(away, "US"), row(away, "US"), away).tone, "info");
  assert.equal(judge(row(away, "US"), row(away2, "JP"), home).tone, "info");
  // The proxy hides IPv6 from web requests while WebRTC still shows it.
  const v6 = judge(error, error, "2408:8207::1", "IPv6");
  assert.equal(v6.tone, "warn");
  assert.match(v6.text, /网页请求却没有测到 IPv6 出口/);
  assert.equal(judge(error, { state: "loading" }, "2408:8207::1", "IPv6").tone, "info");

  // Once its place is known, that decides.
  const placed = (domestic, overseas, webrtc, options) => diagnose({ domestic, overseas, webrtc }, {}, undefined, options).at(-1);
  const us = row(away, "US");
  const leak = placed(us, us, row(home, "CN"));
  assert.equal(leak.tone, "warn");
  assert.match(leak.note, /^按归属地库，它在中国，海外出口却在美国：WebRTC 没有走同一条线路/);
  assert.equal(placed(row(home, "CN"), us, row(home2, "CN")).tone, "warn");
  const pool = placed(us, us, row(away2, "US"));
  assert.equal(pool.tone, "info");
  assert.match(pool.note, /都在美国$/);
  assert.equal(placed(row(home, "CN"), row(home, "CN"), row(home2, "CN")).tone, "info");
  for (const webrtc of [row(home, "CN"), row(away2, "US")]) {
    assert.doesNotMatch(placed(us, us, webrtc, { hidePlaces: true }).text, /中国|美国/);
  }
  // Without an IPv6 exit, the IPv4 one tells where overseas sites see the visitor.
  const only6 = (country) => diagnose({ domestic: us, overseas: us }, { domestic: error, overseas: error, webrtc: row("2408:8207::1", country) }).at(-1);
  assert.equal(only6("CN").tone, "warn");
  assert.equal(only6("US").tone, "info");
  assert.match(only6("US").note, /^网页请求没有测到 IPv6 出口，但/);
});

test("networkDuration reads this request's Resource Timing entry", () => {
  const entries = [
    { startTime: 100, responseEnd: 180 },
    { startTime: 500.4, responseEnd: 612.2 },
  ];
  assert.equal(networkDuration(entries, 500), 112, "uses the entry that started with this request");
  assert.equal(networkDuration(entries, 600), null, "an older request to the same URL does not count");
  assert.equal(networkDuration([{ startTime: 500, responseEnd: 0 }], 500), null, "an unfinished entry does not count");
  assert.equal(networkDuration([], 500), null);
  // A later request to the same URL that finished first is listed after this one.
  assert.equal(networkDuration([{ startTime: 500.2, responseEnd: 900 }, { startTime: 650, responseEnd: 700 }], 500), 400);
  assert.equal(networkDuration([{ startTime: 650, responseEnd: 700 }], 500), null, "not this request's entry");
});

test("domestic echoes file Hong Kong, Macau and Taiwan under 中国; the flag must not", () => {
  const cases = [
    [["中国 香港 香港", "PCCW"], "HK"], [["中国", "香港", "电讯盈科"], "HK"], [["中国", "澳门"], "MO"], [["中国 台湾 台北"], "TW"],
    [["中国 上海 上海", "电信"], "CN"], [["中国"], "CN"], [["美国 Iowa Council Bluffs"], "US"], [["香港"], "HK"], [[], ""],
  ];
  for (const [details, code] of cases) assert.equal(countryOfDetails(details), code, details.join("/"));
  assert.equal(countryLabel("HK"), "中国香港");
  assert.equal(countryLabel("US"), "美国");
});

test("diagnose says where the exits are, and keeps places out of a redacted report", () => {
  const row = (ip, country) => ({ state: "success", result: getAddress(ip), country });
  const place = (domestic, overseas, options) => diagnose({ domestic, overseas }, {}, undefined, options)[1]?.text;
  const cn = row("114.114.114.114", "CN"), us = row("8.8.8.8", "US");
  assert.equal(place(cn, us), "按归属地库，国内出口在中国，海外出口在美国：国内流量留在境内，海外流量走了境外线路，分流已生效");
  assert.equal(place(row("8.8.4.4", "JP"), us), "按归属地库，国内出口在日本，海外出口在美国");
  assert.equal(place(cn, us, { hidePlaces: true }), "按归属地库，两个出口在不同的国家或地区");
  assert.match(place(cn, cn), /没有经过境外代理/);
  assert.equal(place(us, us), "国内服务看到的也是美国的地址。如果你人在中国大陆，说明国内网站也走了代理（全局代理）");
  assert.equal(place(us, us, { hidePlaces: true }), undefined);
  assert.match(place(cn, row("114.114.115.115", "CN")), /都在中国大陆，海外访问没有经过境外代理/);
  assert.match(place(row("8.8.4.4", "US"), us), /都在美国，可能是运营商的多个出口/);
  assert.match(place(cn, row("114.114.115.115", "CN"), { hidePlaces: true }), /都在同一国家或地区，可能/);
  assert.equal(place(cn, row("8.8.8.8")), undefined, "one unknown place gives no conclusion");
  assert.equal(place(row("8.8.8.8", "CN"), us), undefined, "databases that disagree about one address give no conclusion");
});

test("diagnose reports IPv6 that does not follow the IPv4 split", () => {
  const row = (ip, country) => ({ state: "success", result: getAddress(ip), country });
  const v4 = { domestic: row("114.114.114.114", "CN"), overseas: row("8.8.8.8", "US") };
  const v6 = (a, b) => ({ domestic: row(a), overseas: row(b) });
  const line = (rows, ipv6) => diagnose(rows, ipv6).find(({ text }) => text.includes("IPv6"));
  // Same /64, different temporary address: still the same exit.
  const bypass = line(v4, v6("2408:8207::1", "2408:8207::2"));
  assert.equal(bypass.tone, "warn");
  assert.match(bypass.text, /绕开分流规则/);
  assert.equal(line(v4, v6("2408:8207::1", "2606:4700::2")).text, "IPv6 的国内和海外检测使用不同出口");
  // Two exits of one carrier are not a proxy split, so IPv6 has nothing to bypass.
  assert.equal(line({ ...v4, overseas: row("114.114.115.115", "CN") }, v6("2408:8207::1", "2408:8207::1")).tone, "info");
  // WebRTC may expose another temporary address of the same /64.
  const webrtc = diagnose({}, { ...v6("2408:8207::1", "2606:4700::2"), webrtc: row("2408:8207::9") }).at(-1);
  assert.match(webrtc.text, /与国内检测出口一致/);
  assert.match(diagnose({ ...v4, google: { state: "error" } })[2].text, /网段$/);
  assert.match(diagnose({ domestic: v4.domestic, overseas: v4.domestic, google: { state: "error" } })[2].text, /属于正常情况/);
  const error = { state: "error" };
  assert.match(line(v4, { domestic: error, overseas: error, google: error }).text, /没有检测到 IPv6/);
  assert.equal(line(v4, { domestic: error, overseas: error, google: error, cloudflare: row("2606:4700::2") }), undefined);
  assert.equal(line(v4, { domestic: error, overseas: { state: "loading" }, google: error }), undefined);
  assert.equal(line({ domestic: error, overseas: error }, { domestic: error, overseas: error, google: error }), undefined, "offline says nothing about IPv6");
  // Without both places the two IPv4 exits could be one carrier's pool.
  assert.equal(line({ ...v4, overseas: row("8.8.8.8") }, v6("2408:8207::1", "2408:8207::1")).tone, "info");
  const direct = { domestic: v4.domestic, overseas: v4.domestic, google: error };
  assert.ok(diagnose(direct, {}, undefined, { hidePlaces: true }).every(({ text }) => !text.includes("大陆")));
});

test("reads resolver addresses and explains where they are compared with the exits", () => {
  const entry = (type, ip, country, asn) => ({ type, ip, country, asn, org: "x" });
  const servers = readBashws([entry("ip", "34.1.1.1", "us", "AS1 Own"), entry("dns", "8.8.8.8", "us", "AS15169 Google LLC"),
    entry("dns", "2606:4700::1", "us", "AS15169 Google LLC"), entry("dns", "10.0.0.1", "", ""), entry("conclusion", "DNS may be leaking.", "", "")]);
  assert.deepEqual(servers.map(({ ip, code, network }) => [ip, code, network]),
    [["8.8.8.8", "US", "Google LLC · AS15169"], ["2606:4700::1", "US", "Google LLC · AS15169"], ["10.0.0.1", "", "x"]]);
  assert.deepEqual(groupResolvers(servers), [
    { text: "美国 · Google LLC · AS15169", flag: flagEmoji("US"), ips: ["8.8.8.8", "2606:4700::1"] },
    { text: "内网地址", flag: "", ips: ["10.0.0.1"] },
  ]);
  for (const nothing of [undefined, null, {}, [null, "x"]]) assert.deepEqual(readBashws(nothing), []);

  const at = (...codes) => codes.map((code) => ({ code }));
  const split = { domestic: "CN", overseas: "US" };
  const leak = dnsLine(at("CN", "CN"), split);
  assert.equal(leak.tone, "warn");
  assert.match(leak.text, /^DNS 服务器在中国，海外出口在美国：.*可能没有经过代理解析/);
  assert.match(dnsLine(at("CN", "US"), split).text, /^部分 DNS/);
  // A global proxy hides the domestic exit, so the mainland resolver alone gives it away.
  assert.equal(dnsLine(at("CN"), { domestic: "US", overseas: "US" }).tone, "warn");
  assert.equal(dnsLine(at("DE"), { domestic: "DE", overseas: "US" }).tone, "warn");
  assert.deepEqual(dnsLine(at("US"), split), { tone: "info", text: "DNS 服务器和海外出口都在美国" });
  assert.equal(dnsLine(at("CN"), { domestic: "CN", overseas: "CN" }).tone, "info");
  const nearby = dnsLine(at("US", "US"), { domestic: "CN", overseas: "HK" });
  assert.equal(nearby.tone, "info");
  assert.match(nearby.text, /就近的节点，不代表有问题/);
  // Say nothing without both sides, and never name a place in a redacted report.
  assert.equal(dnsLine(at(""), split), null);
  assert.equal(dnsLine([], split), null);
  assert.equal(dnsLine(at("CN"), { domestic: "CN" }), null);
  for (const codes of [["CN"], ["US"], ["SG"]]) assert.doesNotMatch(dnsLine(at(...codes), split, { hidePlaces: true }).text, /中国|美国|新加坡/);
});
