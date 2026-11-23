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

“更多检测”是第二个折叠面板，AWS 和 Cloudflare 各一张卡片，卡内分 IPv4、IPv6 两行，随主检测一起运行。`checkip.amazonaws.com` 只有 A 记录，`checkip.global.api.aws` 是 AWS 的双栈端点；Cloudflare 栏直接按 IP 地址访问公共 DNS 的 trace 页面，不经过域名解析和按域名分流的规则。CSP 的来源语法无法写 IPv6 字面量，所以这四个地址由沙盒 iframe 中的 `public/probe/index.html` 请求（以 `/probe/` 加载，避免 Pages 对 `.html` 的 308 跳转）：它只接受允许列表里的 trace 地址，用自己的 CSP（`connect-src https:`），自行计时两次（首连和复用连接），再把结果传回主页面；失败时一并传回耗时。probe 的请求超时从 iframe 就绪后才开始计算，主页面另给 iframe 5 秒加载时间。两个 IP 都失败后，才会改用只有 A 或 AAAA 记录的 `ipv4.` / `ipv6.cloudflare-dns.com`（`lastResort`，不参与 2.5 秒并发），行内会注明改经域名访问。主页面的 CSP 只作用于 `/` 和 `/index.html`。Cloudflare 行另外显示 trace 返回的接入节点（`colo`，机场代码）和 WARP、Zero Trust 网关状态。

端点配置在 `public/endpoints.js`，纯函数在 `public/lib.js`，页面逻辑在 `public/app.js`。

### 探测流程

- 主区域六行和“更多检测”四行并行检测，每行只接受对应地址族的结果。
- 每行先请求主端点。主端点失败时立即请求下一个；2.5 秒内没有响应时同时请求下一个，先成功的结果生效，其余请求取消。单次请求超时为 10 秒（归属地查询相同）。
- `dns.google` 和 `myip.ipip.net` 同时有 A 和 AAAA 记录。这类双栈请求在同一栏的两行之间共用一次：浏览器经 IPv6 连接时，结果计入 IPv6 行，IPv4 行再去请求只有 IPv4 的端点。
- 用到备用端点时，行内写明主端点失败或超时的原因；网络失败会附上耗时，便于区分“很快被拒绝或重置”和“一直没有响应”。
- 每张卡片标题右侧有重试按钮，只重新检测这张卡片里的行；检测中按钮旋转，全局“重新检测”暂时禁用。Google IPv4 行改用 `8.8.8.8` 时额外注明：IP 字面量不受按域名分流的代理规则影响。
- 国内 IPv6 主端点是 JSONP，脚本加载失败时沙盒 iframe 立即回报，不必等到超时。
- 延迟标签显示第二次请求的耗时。第二次复用已建立的连接，接近一次网络往返；“首连”是第一次请求的耗时，包含 DNS 解析、TCP/TLS 握手和代理转发。国内 IPv6 主端点每次都新建 iframe，`uapis.cn` 的免费额度按访客计量（`quota`），这两处只显示首连耗时。

### Google 网段

“从 Google 测试”查询 `o-o.myaddr.l.google.com` 的 TXT 记录。Google 权威 DNS 回显它从 Google Public DNS 收到的 EDNS 客户端前缀，页面按实际前缀长度显示（常见为 IPv4 /24 和 IPv6 /56）。另外两栏的 IP 落在该网段时，页面会标出它们。

第三栏还提供 Google 官方 Browserinfo 链接，由 Google 页面显示它收到的完整 HTTPS 出口 IP。Browserinfo 的响应缺少跨域许可，页面也限制跨站嵌入。

ip111.cn 的谷歌栏嵌入的 `sspanel.net/ip.php` 校验来源，其他站点无法调用，所以没有采用。第三方接口的跨域策略和服务区域可能变化。

### 归属地与国旗

内网、CGNAT（100.64.0.0/10）、代理 fake-ip 常用的 198.18.0.0/15、ULA 等特殊地址直接标注类型，不查询数据库。其余 IP 取得后，页面向免费 IP 数据库 `ipwho.is`（中文结果，无需密钥）查询归属地和运营商，失败时改用 `api.ipapi.is`，同一 IP 只查一次，结果在 localStorage 中保留一天。检测到的 IP 因此会发送给这两个服务。国内栏直接使用 `uapis.cn` 或 `myip.ipip.net` 自带的归属地。Google 栏按网段首地址查询。

归属地前显示国旗：国家代码取自 ipwho.is，或用浏览器的 `Intl.DisplayNames` 由国家名反查。国旗用站内托管的 Twemoji 国旗字体（`public/fonts/`，来自 country-flag-emoji-polyfill，图形依 CC-BY 4.0 授权，© Twitter），Windows 上也能显示。国内 IPv6 主端点的 JSONP 在沙盒 iframe 中运行，只传回 IP。

页面跟随系统切换浅色和深色配色，并在系统要求减少动态效果时关闭动画。

### 统计

正式站通过 `public/analytics.js` 接入 GA4 的 `ip0 Web` 数据流。标签仅在不含查询参数或片段的正式首页加载，并等第一轮检测完成（最多 15 秒）后才下载，避免影响测速；引荐地址只保留来源域名。检测结果不进入 Analytics 事件。Cloudflare Pages 自动注入的 Cloudflare Web Analytics 也已在 CSP 中放行（脚本 `static.cloudflareinsights.com`，上报 `cloudflareinsights.com` 和本站的 `/cdn-cgi/rum`，后者通过 `connect-src 'self'` 放行），它不使用 Cookie。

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

更换探测域名时，同步更新 `public/_headers` 的 CSP。

### 发布与缓存

修改 `public/` 下的文件后运行：

```sh
node scripts/stamp.js
```

脚本按内容哈希给 `index.html`、`app.js`、`endpoints.js` 中的资源引用加上 `?v=<哈希>`（`lib.js` → `endpoints.js` → `app.js` → `index.html` 依次计算，哈希覆盖下游引用），`node --test` 会在引用过期时失败。HTML 以 `max-age=0, must-revalidate` 提供，新部署后浏览器拿到新 HTML，就会按新的版本号下载脚本和样式，不受自定义域名所在 Cloudflare 站点的 Browser Cache TTL 影响。`index.html` 用 `modulepreload` 让三个脚本模块并行下载。

也可以在 Cloudflare Pages 的构建设置里把构建命令设为 `node scripts/stamp.js`，部署时自动加版本号。修改沙盒回调源码时，同步更新 `app.js` 和 `_headers` 中的回调哈希。`app.js`、`lib.js`、`endpoints.js` 和 `style.css` 以 `no-cache` 提供；即使漏跑 `stamp.js`，浏览器也会重新校验。全站另加 `Cross-Origin-Opener-Policy` 和 `Permissions-Policy`。

## 测试

```sh
node --test
```

测试覆盖地址解析、网段判断、接口响应解析和国家名映射，检查资源引用的版本号是否最新、CSP 是否放行了所有端点、是否残留不再使用的域名，以及 JSONP 回调哈希是否与代码一致。GitHub Actions 在每次推送和拉取请求时运行同一命令。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。
