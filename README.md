# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

页面仿照 ip111.cn 的三栏结构，主区域只显示 IPv4，IPv6 结果折叠在下方，展开后查看。

| 界面项目 | IPv4 请求 | IPv6 请求 |
| --- | --- | --- |
| 从国内测试 | `uapis.cn/api/v1/network/myip`，备用 `myip.ipip.net/json` | `ipv6.testipv6.cn/ip/`，备用 `myip.ipip.net/json` |
| 从海外测试 | `ipinfo.io/json`，备用 `api.ipify.org`、`api-ipv4.ip.sb` | `v6.ipinfo.io/json`，备用 `api6.ipify.org`、`api-ipv6.ip.sb` |
| 从 Google 测试 | `dns.google/resolve`，备用 `8.8.8.8`、`8.8.4.4` | `dns64.dns.google/resolve`，备用同域名的 `/dns-query` |

六路探测并行发出，每行只接受匹配的地址族，页面显示实际响应的域名和响应耗时（毫秒）。检测过程中每行显示实时计时和当前尝试的备用端点，页面顶部进度条显示已完成的路数。

取得 IP 后，页面向免费 IP 数据库 `ipwho.is`（中文结果，无需密钥）查询归属地和运营商，失败时改用 `api.ipapi.is`，同一 IP 只查一次。国内栏直接使用 `uapis.cn` 或 `myip.ipip.net` 自带的归属地。Google 栏按网段首地址查询。归属地前显示国旗：国家代码取自 ipwho.is，或用浏览器的 `Intl.DisplayNames` 由国家名反查。国旗用站内托管的 Twemoji 国旗字体（`public/fonts/`，来自 country-flag-emoji-polyfill，图形依 CC-BY 4.0 授权，© Twitter），Windows 上也能显示。国内 IPv6 主端点的 JSONP 在沙盒 iframe 中运行，只传回 IP。

“从 Google 测试”查询 `o-o.myaddr.l.google.com` 的 TXT 记录。Google 权威 DNS 回显它从 Google Public DNS 收到的 EDNS 客户端前缀，页面按实际前缀长度显示（常见为 IPv4 /24 和 IPv6 /56）。另外两栏的 IP 落在该网段时，页面会标出它们。IPv4 备用端点使用 IP 字面量，可能命中不同的分流规则。IPv6 行使用只有 AAAA 记录的 `dns64.dns.google`。

第三栏还提供 Google 官方 Browserinfo 链接，由 Google 页面显示它收到的完整 HTTPS 出口 IP。Browserinfo 的响应缺少跨域许可，页面也限制跨站嵌入。

ip111.cn 的谷歌栏嵌入的 `sspanel.net/ip.php` 校验来源，其他站点无法调用，所以没有采用。第三方接口的跨域策略和服务区域可能变化。

正式站通过 `public/analytics.js` 接入 GA4 的 `ip0 Web` 数据流。标签仅在 `https://ip0.hackx64.eu.org` 加载，检测结果不进入 Analytics 事件。页面地址会去掉查询参数和片段，引荐来源只保留来源网站。

## 本地运行

```sh
python3 -m http.server 8787 --bind 127.0.0.1 --directory public
```

打开 [本地预览](http://127.0.0.1:8787/)。Python 服务器用于静态文件预览，Cloudflare Pages 部署会应用 `public/_headers` 中的响应头。

## Cloudflare Pages 部署

1. 在 Workers & Pages 中创建 Pages 项目，连接 GitHub 的 `txdywy/ip0` 仓库。
2. 生产分支选 `main`，框架预设选 None，构建命令留空，输出目录填 `public`。
3. 首次部署通过后，在 Pages 项目的 Custom domains 中添加 `ip0.hackx64.eu.org`。
4. 打开正式域名，检查每张卡片的请求是否从浏览器直接发出，确认国内端点允许正式来源跨域读取。

端点配置在 `public/app.js`。更换探测域名时，同步更新 `public/_headers` 的 CSP。修改沙盒回调源码时，同步更新两处 CSP 中的回调哈希。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。
