# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

页面仿照 ip111.cn 的三栏结构，主区域只显示 IPv4，IPv6 结果折叠在下方，展开后查看。

| 界面项目 | IPv4 请求 | IPv6 请求 |
| --- | --- | --- |
| 从国内测试 | `uapis.cn/api/v1/network/myip`，备用 `myip.ipip.net/json` | `ipv6.testipv6.cn/ip/`，备用 `myip.ipip.net/json` |
| 从海外测试 | `api.ipify.org`，备用 `api-ipv4.ip.sb` | `api6.ipify.org`，备用 `api-ipv6.ip.sb` |
| 从 Google 测试 | `dns.google/resolve`，备用 `8.8.8.8`、`8.8.4.4` | `dns.google/resolve`，备用 `dns64.dns.google` 的 `/resolve` 和 `/dns-query` |
| 更多检测 · AWS | `checkip.amazonaws.com`，备用 `checkip.global.api.aws` | `checkip.global.api.aws` |
| 更多检测 · Cloudflare | `1.1.1.1/cdn-cgi/trace`，备用 `1.0.0.1`，最后退到 `ipv4.cloudflare-dns.com` | `[2606:4700:4700::1111]/cdn-cgi/trace`，备用 `[2606:4700:4700::1001]`，最后退到 `ipv6.cloudflare-dns.com` |

“更多检测”是第二个折叠面板，AWS 和 Cloudflare 各一张卡片，卡内分 IPv4、IPv6 两行。它与主检测同时开始，各自显示完成状态。AWS 使用的 `checkip.amazonaws.com` 只有 A 记录，`checkip.global.api.aws` 是双栈端点。双栈端点回显 IPv4 时，IPv6 行标为“IPv6 未验证”。

Cloudflare 优先按 IP 地址访问公共 DNS 的 trace 页面。按 IP 地址访问会跳过域名解析，仍可能经过按 IP 分流或全局代理。CSP 的来源语法无法写 IPv6 字面量，四个 IP 地址由 `/probe/` 的沙盒 iframe 请求。iframe 只访问允许列表中的 trace 地址，按主页面的指令逐次测速。iframe 有 5 秒就绪时间，请求超时从就绪后开始计时。两个 IP 都失败后才尝试同地址族的域名，并在行内标注。Cloudflare 行还显示接入节点、WARP 和 Zero Trust 网关状态。

端点配置在 `public/endpoints.js`，响应解析在 `public/lib.js`，请求调度在 `public/probe-runner.js`，页面逻辑在 `public/app.js`。

### 探测流程

- 主区域六行和“更多检测”四行并行检测，每行只接受对应地址族的结果。
- 每行先请求主端点。当前端点失败或 2.5 秒未响应时尝试下一个，最先取得有效回显的结果生效。单次请求超时为 10 秒，归属地查询使用相同超时。Cloudflare 域名备用端点会等待前两个 IP 端点都失败。
- `dns.google` 和 `myip.ipip.net` 同时有 A 和 AAAA 记录。同一轮检测共用双栈请求，回显计入匹配的地址族。两行都已取得结果时，会取消仍在等待的共享请求。
- 行内标明使用的备用端点及此前尝试的状态。网络失败会附上耗时。
- 每张卡片的重试按钮只重新检测当前卡片。顶部“重新检测”在主区域完成后恢复可用，“更多检测”仍在运行时会继续原来的请求。
- 国内 IPv6 主端点是 JSONP，脚本加载失败时沙盒 iframe 会立即回报。
- 延迟标签显示首次请求耗时。复测回显与首次一致时，同时显示复测耗时。首次和复测都可能包含 DNS 解析、握手和代理转发。国内 IPv6 主端点和计量端点 `uapis.cn` 只取一次样本。

### Google 网段

“从 Google 测试”查询 `o-o.myaddr.l.google.com` 的 TXT 记录。Google 权威 DNS 回显它从 Google Public DNS 收到的 EDNS 客户端前缀，页面按实际前缀长度显示，常见为 IPv4 /24 和 IPv6 /56。长度为零的前缀表示没有可比较的网段。页面会按国内、海外两栏的当前 IP 更新匹配提示。

第三栏还提供 Google 官方 Browserinfo 链接，由 Google 页面显示它收到的完整 HTTPS 出口 IP。Browserinfo 的响应缺少跨域许可，页面也限制跨站嵌入。

ip111.cn 的谷歌栏嵌入的 `sspanel.net/ip.php` 校验来源，其他站点无法调用，所以没有采用。第三方接口的跨域策略和服务区域可能变化。

### 归属地与国旗

内网、CGNAT、代理 fake-ip 常用地址、文档示例地址等特殊地址直接标注类型。其余地址使用探测端点自带的归属地，或发给免费 IP 数据库 `ipwho.is` 查询，失败时改用 `api.ipapi.is`。Google 栏按网段首地址查询。结果只在当前页面的内存中缓存，最多 64 条、复用 24 小时。打开新版页面时会清理旧版在 `localStorage` 中留下的归属地缓存。

归属地前显示国旗：国家代码取自 ipwho.is，或用浏览器的 `Intl.DisplayNames` 由国家名反查。国旗用站内托管的 Twemoji 国旗字体（`public/fonts/`，来自 country-flag-emoji-polyfill，图形依 CC-BY 4.0 授权，© Twitter），Windows 上也能显示。国内 IPv6 主端点的 JSONP 在沙盒 iframe 中运行，只传回 IP。

页面跟随系统切换浅色和深色配色，并在系统要求减少动态效果时关闭动画。

### 统计

正式站通过 `public/analytics.js` 接入 GA4 的 `ip0 Web` 数据流。标签仅在不含查询参数或片段的正式首页加载，并等待进行中的探测和复测结束。引荐地址只保留来源域名。检测结果不进入 Analytics 事件。Cloudflare Pages 自动注入的 Cloudflare Web Analytics 也已在 CSP 中放行。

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

更换探测域名时，同步更新 `public/_headers` 的 CSP。修改沙盒探测页的内联脚本时，更新该页两个路径的 CSP 哈希。

### 发布与缓存

修改 `public/` 下的文件后运行：

```sh
node scripts/stamp.js
```

脚本按依赖顺序给资源引用加上内容哈希 `?v=<哈希>`，`node --test` 会在引用过期时失败。浏览器重新验证并取得新 HTML 后，会按新的版本号下载脚本和样式。Cloudflare Pages 默认以 `max-age=0, must-revalidate` 提供 HTML。自定义域名的缓存规则可能覆盖默认值，生产域名应让浏览器遵守源站 HTML 缓存头。

也可以在 Cloudflare Pages 的构建设置里把构建命令设为 `node scripts/stamp.js`。修改国内 IPv6 的 JSONP 回调源码时，同步更新 `app.js` 和 `_headers` 中的回调哈希。JavaScript 和 CSS 以 `no-cache` 提供。

## 测试

```sh
node --test
npm ci
npx playwright install chromium
npm run test:browser
```

测试需要 Node.js 22 或更新版本。Node 测试覆盖解析、探测调度、CSP 和资源哈希。Chromium 测试使用模拟端点，验证重试、缓存过期、首轮完成状态、沙盒测速和统计加载。GitHub Actions 在每次推送和拉取请求时运行两组测试。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。
