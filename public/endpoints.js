// Probe and lookup endpoints. When adding a host, the CSP test in tests/ checks
// that public/_headers allows it.
//
// stack: "IPv4" or "IPv6" when the host only has A or AAAA records, "dual" when
// it has both. A dual-stack request is shared by both rows of a column, so an
// answer in the "wrong" family still fills the other row.
// request: "json" (default), "bytes" for binary bodies, "jsonp" for the
// sandboxed script loader in app.js.
// literal: the host is an IP address, so domain-based proxy rules do not apply.

import { readGoogle, readGoogleWire, readIp, readIpapi, readIpip, readIpwho, readUapis } from "./lib.js";

export const googleEcho = "/resolve?name=o-o.myaddr.l.google.com&type=TXT";
// RFC 8484 GET form of the same TXT query, for hosts that only serve wire format.
export const googleWireQuery = "AAABAAABAAAAAAAAA28tbwZteWFkZHIBbAZnb29nbGUDY29tAAAQAAE";

const ipip = { url: "https://myip.ipip.net/json", stack: "dual", geo: true, read: readIpip };
const dnsGoogle = { url: `https://dns.google${googleEcho}`, stack: "dual", read: readGoogle };

export const groups = {
  domestic: "国内",
  overseas: "海外",
  google: "Google",
};

export const probes = {
  domestic: {
    IPv4: [
      { url: "https://uapis.cn/api/v1/network/myip", stack: "IPv4", geo: true, read: readUapis },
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
      { url: `https://8.8.8.8${googleEcho}`, stack: "IPv4", literal: true, read: readGoogle },
      { url: `https://8.8.4.4${googleEcho}`, stack: "IPv4", literal: true, read: readGoogle },
    ],
    IPv6: [
      dnsGoogle,
      // dns64.dns.google only has AAAA records, so it always measures the IPv6 path.
      { url: `https://dns64.dns.google${googleEcho}`, stack: "IPv6", read: readGoogle },
      {
        url: `https://dns64.dns.google/dns-query?dns=${googleWireQuery}`,
        stack: "IPv6",
        request: "bytes",
        read: readGoogleWire,
      },
    ],
  },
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
