// Probe and lookup endpoints. When adding a host, the CSP test in tests/ checks
// that public/_headers allows it.
//
// stack: "IPv4" or "IPv6" when the host only has A or AAAA records, "dual" when
// it has both. A dual-stack request is shared by both rows of a column, so an
// answer in the "wrong" family still fills the other row.
// request: "json" (default), "text" for plain bodies, "bytes" for binary bodies, "frame" for
// public/probe/, which fetches IP-literal URLs that the main page's CSP cannot name, and
// "jsonp" for script echoes that the same sandboxed page loads.
// literal: the host is an IP address, so domain-based proxy rules do not apply.
// lastResort: start only after every earlier endpoint failed, never as a hedge.
// region: "cn" for endpoints that only serve mainland China; checks from abroad cannot verify them.
// quota: the free tier is metered per visitor, so skip the follow-up request.
// "stun" requests gather WebRTC candidates from a STUN server over UDP; CSP
// connect-src does not govern WebRTC, and `host` names the server for display.

import { readBashws, readGoogle, readGoogleWire, readIp, readIpapi, readIpip, readIpwho, readStun, readText, readTrace, readUapis } from "./lib.7a0e5ef708.js";

export const googleEcho = "/resolve?name=o-o.myaddr.l.google.com&type=TXT";
// RFC 8484 GET form of the same TXT query, for hosts that only serve wire format.
export const googleWireQuery = "AAABAAABAAAAAAAAA28tbwZteWFkZHIBbAZnb29nbGUDY29tAAAQAAE";

// CORS availability differs by region. Keep verifying the actual response for each runner.
const ipip = { url: "https://myip.ipip.net/json", stack: "dual", geo: true, region: "cn", read: readIpip };
const dnsGoogle = { url: `https://dns.google${googleEcho}`, stack: "dual", kind: "subnet", read: readGoogle };


function stun(host, port, family) {
  return { url: `stun:${host}:${port}`, host, stack: family, request: "stun", read: readStun(family) };
}

export const groups = {
  domestic: "国内",
  overseas: "海外",
  google: "Google",
  aws: "AWS",
  cloudflare: "Cloudflare",
  webrtc: "WebRTC",
};

// Columns shown in the folded "更多检测" panel, one card per column with both families.
export const extraGroups = ["aws", "cloudflare", "webrtc"];

export const probes = {
  domestic: {
    IPv4: [
      { url: "https://uapis.cn/api/v1/network/myip", stack: "IPv4", geo: true, quota: true, read: readUapis },
      // DNSPod's DDNS echo has only an A record and sends a CORS header to every origin, so it still
      // answers when ipip.net withholds that header (seen for requests that leave China first).
      { url: "https://ipv4.ddnspod.com/", stack: "IPv4", request: "text", read: readText },
      ipip,
    ],
    IPv6: [
      { url: "https://ipv6.testipv6.cn/ip/", stack: "IPv6", request: "jsonp", read: readIp },
      ipip,
    ],
  },
  overseas: {
    IPv4: [
      { url: "https://api.ipify.org/?format=json", stack: "IPv4", read: readIp },
      { url: "https://api-ipv4.ip.sb/jsonip", stack: "IPv4", read: readIp },
    ],
    IPv6: [
      { url: "https://api6.ipify.org/?format=json", stack: "IPv6", read: readIp },
      { url: "https://api-ipv6.ip.sb/jsonip", stack: "IPv6", read: readIp },
    ],
  },
  google: {
    IPv4: [
      dnsGoogle,
      { url: `https://8.8.8.8${googleEcho}`, stack: "IPv4", literal: true, kind: "subnet", read: readGoogle },
      { url: `https://8.8.4.4${googleEcho}`, stack: "IPv4", literal: true, kind: "subnet", read: readGoogle },
    ],
    IPv6: [
      dnsGoogle,
      // dns64.dns.google only has AAAA records, so it always measures the IPv6 path.
      { url: `https://dns64.dns.google${googleEcho}`, stack: "IPv6", kind: "subnet", read: readGoogle },
      {
        url: `https://dns64.dns.google/dns-query?dns=${googleWireQuery}`,
        stack: "IPv6",
        request: "bytes",
        kind: "subnet", read: readGoogleWire,
      },
    ],
  },
  aws: {
    IPv4: [
      { url: "https://checkip.amazonaws.com/", stack: "IPv4", request: "text", read: readText },
      { url: "https://checkip.global.api.aws/", stack: "dual", request: "text", read: readText },
    ],
    // AWS's dual-stack checkip; it answers in whichever family the browser picks.
    IPv6: [{ url: "https://checkip.global.api.aws/", stack: "dual", request: "text", read: readText }],
  },
  // Cloudflare's public resolver addresses, reached directly by IP.
  cloudflare: {
    IPv4: [
      { url: "https://1.1.1.1/cdn-cgi/trace", stack: "IPv4", literal: true, request: "frame", read: readTrace },
      { url: "https://1.0.0.1/cdn-cgi/trace", stack: "IPv4", literal: true, request: "frame", read: readTrace },
      { url: "https://ipv4.cloudflare-dns.com/cdn-cgi/trace", stack: "IPv4", lastResort: true, request: "text", read: readTrace },
    ],
    IPv6: [
      { url: "https://[2606:4700:4700::1111]/cdn-cgi/trace", stack: "IPv6", literal: true, request: "frame", read: readTrace },
      { url: "https://[2606:4700:4700::1001]/cdn-cgi/trace", stack: "IPv6", literal: true, request: "frame", read: readTrace },
      { url: "https://ipv6.cloudflare-dns.com/cdn-cgi/trace", stack: "IPv6", lastResort: true, request: "text", read: readTrace },
    ],
  },
  // WebRTC asks STUN servers over UDP, which an HTTP proxy may not carry.
  webrtc: {
    IPv4: [stun("stun.cloudflare.com", 3478, "IPv4"), stun("stun.l.google.com", 19302, "IPv4")],
    IPv6: [stun("stun.cloudflare.com", 3478, "IPv6"), stun("stun.l.google.com", 19302, "IPv6")],
  },
};

// The DNS exit check, run only when the visitor asks for it. The browser looks up a few names under a
// one-time ID; only bash.ws's own name server can answer those, so it sees which resolvers ask and lists
// them for that ID. Its terms allow automated requests, and it offers the test for use on other sites.
export const dnsExit = {
  host: "bash.ws",
  sources: ["https://bash.ws", "https://*.bash.ws"],
  id: { url: "https://bash.ws/id", request: "text", read: (text) => String(text).trim().match(/^[a-z0-9]{8,40}$/i)?.[0] },
  names: (id) => [1, 2, 3, 4, 5, 6].map((label) => `https://${label}.${id}.bash.ws/`),
  result: (id) => ({ url: `https://bash.ws/dnsleak/test/${id}?json` }),
  read: readBashws,
};

// Free, keyless, CORS-enabled IP databases, tried in order.
export const geoProviders = [
  {
    host: "ipwho.is",
    url: (ip) =>
      `https://ipwho.is/${encodeURIComponent(ip)}?lang=zh-CN&fields=success,message,country,country_code,region,city,connection`,
    read: readIpwho,
  },
  {
    host: "ipapi.is",
    url: (ip) => `https://api.ipapi.is/?q=${encodeURIComponent(ip)}`,
    read: readIpapi,
  },
];
