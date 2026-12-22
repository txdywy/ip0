# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

页面仿照 ip111.cn 的三栏结构，主区域只显示 IPv4，IPv6 结果折叠在下方，展开后查看。

| 界面项目 | IPv4 请求 | IPv6 请求 |
| --- | --- | --- |
| 从国内测试 | `uapis.cn/api/v1/network/myip`，备用 `ipv4.ddnspod.com`、`myip.ipip.net/json` | `ipv6.testipv6.cn/ip/`，备用 `myip.ipip.net/json` |
| 从海外测试 | `api.ipify.org`，备用 `api-ipv4.ip.sb` | `api6.ipify.org`，备用 `api-ipv6.ip.sb` |
| 从 Google 测试 | `dns.google/resolve`，备用 `8.8.8.8`、`8.8.4.4` | `dns.google/resolve`，备用 `dns64.dns.google` 的 `/resolve` 和 `/dns-query` |
| 更多检测 · AWS | `checkip.amazonaws.com`，备用 `checkip.global.api.aws` | `checkip.global.api.aws` |
| 更多检测 · WebRTC | STUN `stun.cloudflare.com:3478`，备用 `stun.l.google.com:19302` | 同左 |
| 更多检测 · Cloudflare | `1.1.1.1/cdn-cgi/trace`，备用 `1.0.0.1`，最后退到 `ipv4.cloudflare-dns.com` | `[2606:4700:4700::1111]/cdn-cgi/trace`，备用 `[2606:4700:4700::1001]`，最后退到 `ipv6.cloudflare-dns.com` |

“更多检测”是第二个折叠面板，AWS、Cloudflare 和 WebRTC 各一张卡片，卡内分 IPv4、IPv6 两行。AWS 和 Cloudflare 与主检测同时开始，各自显示完成状态。WebRTC 默认不发出请求；手动启用后仅在当前页面生效，第三方 STUN 服务会看到 UDP 链路的出口 IP。AWS 使用的 `checkip.amazonaws.com` 只有 A 记录，`checkip.global.api.aws` 是双栈端点。双栈端点回显 IPv4 时，IPv6 行标为“IPv6 未验证”。

Cloudflare 优先按 IP 地址访问公共 DNS 的 trace 页面。按 IP 地址访问会跳过域名解析，仍可能经过按 IP 分流或全局代理。CSP 的来源语法无法写 IPv6 字面量，四个 IP 地址由 `/probe/` 的沙盒 iframe 请求。iframe 只访问允许列表中的 trace 地址，按主页面的指令逐次测速。iframe 有 5 秒就绪时间，请求超时从就绪后开始计时。两个 IP 都失败后才尝试同地址族的域名，并在行内标注。Cloudflare 行还显示接入节点、WARP 和 Zero Trust 网关状态。

端点配置在 `public/endpoints.js`，响应解析在 `public/lib.js`，请求调度在 `public/probe-runner.js`，页面逻辑在 `public/app.js`，报告和诊断使用 `public/report.js` 读取同一轮的结构化结果。

### 探测流程

- 主检测有六行；“更多检测”默认运行四行，启用 WebRTC 后运行六行。每行只接受对应地址族的结果。
- 每行先请求主端点。当前端点失败或 2.5 秒未响应时尝试下一个，最先取得有效回显的结果生效。HTTP 请求与归属地查询超时为 10 秒，STUN 超时为 5 秒。同一行的各端点共用 10 秒：全部不通时到点一起放弃，不会因为后启动的备用端点拖到 15 秒。Cloudflare 的域名备用端点另有自己的 10 秒。Cloudflare 域名备用端点会等待前两个 IP 端点都失败。
- `dns.google` 和 `myip.ipip.net` 同时有 A 和 AAAA 记录。同一轮检测共用双栈请求，回显计入匹配的地址族。两行都已取得结果时，会取消仍在等待的共享请求。
- 行内标明使用的备用端点及此前尝试的状态。网络失败会附上耗时。
- 每张卡片的重试按钮只重新检测当前卡片。顶部“重新检测”在主区域完成后恢复可用，“更多检测”仍在运行时会先完成原来的请求，再补测最新一轮。诊断和复制报告不会混用不同轮次的结果。
- 重新检测后，分流诊断会列出与上次相比变化的出口。全都没变时提示浏览器可能复用了旧连接：切换代理节点不会让浏览器关闭已建立的连接，网页也无法关闭它们。
- 回到打开超过 10 分钟的页面时，摘要会注明结果的时间。离线打开、没有任何结果的页面在恢复联网后自动重测一次。
- 测速与出口检测不同时进行：测速开始前最多等 4 秒让检测结束，测速期间停用重新检测，免得互相影响速率和延迟。
- 国内 IPv6 主端点是 JSONP，由 `/probe/` 沙盒页加载并在页内计时。脚本加载失败，或加载完却没有调用回调（例如维护页），都会立即回报，不等超时。
- 延迟标签显示首次请求耗时。复测回显与首次一致时，同时显示复测耗时。首次和复测都可能包含 DNS 解析、握手和代理转发。耗时取浏览器的 Resource Timing 记录（从发出请求到收完最后一个字节），不含页面渲染时主线程忙、回调晚执行的那段等待；浏览器没有记录时才退回脚本计时。计量端点 `uapis.cn` 和 STUN 只取一次样本。国内 IPv6 主端点成功后在沙盒内再取一次。复测变化或失败时显示文字说明，保留首次结果。

- 首次检测不等模块脚本：`index.html` 的内联脚本在 HTML 到达时就向各行第一个 JSON/文本端点发出请求（`window.ip0Early`），`app.js` 加载后直接接手这些结果与计时，之后的重试和复测照常请求。每个提前请求从发出时计时，10 秒会实际取消；备用端点胜出时取消仍在进行的请求。内联列表须与 `endpoints.js` 一致，测试会检查。
- 首轮总用时从最早的主探测发出时计算。所有检测中的行共用一个 250 ms 计时器刷新耗时，减少低端手机上的样式重算和布局。

### Google 网段

“从 Google 测试”查询 `o-o.myaddr.l.google.com` 的 TXT 记录。Google 权威 DNS 回显它从 Google Public DNS 收到的 EDNS 客户端前缀，页面按实际前缀长度显示，常见为 IPv4 /24 和 IPv6 /56。长度为零的前缀表示没有可比较的网段。单 IP 回显不接受 CIDR。Google JSON 只采用成功响应中的 TXT 记录，二进制备用同时校验媒体类型、DNS 状态、问题、应答名称和记录边界。页面会按国内、海外两栏的当前 IP 更新匹配提示。

第三栏还提供 Google 官方 Browserinfo 链接，由 Google 页面显示它收到的完整 HTTPS 出口 IP。Browserinfo 的响应缺少跨域许可，页面也限制跨站嵌入。

ip111.cn 的谷歌栏嵌入的 `sspanel.net/ip.php` 校验来源，其他站点无法调用，所以没有采用。第三方接口的跨域策略和服务区域可能变化。

### 归属地与国旗

内网、CGNAT、代理 fake-ip 常用地址、文档示例地址等特殊地址直接标注类型，不用于公网出口比对。WebRTC 不会为候选地址额外发出归属地请求。其余地址使用探测端点自带的归属地，或发给免费 IP 数据库 `ipwho.is` 查询，失败时改用 `api.ipapi.is`。页面一打开就预先连接 `ipwho.is`（只握手，不发送请求），归属地能早约一个往返显示；要测延迟的探测端点一律不预连接，免得首次延迟偏低。Google 栏按网段首地址查询。结果只在当前页面的内存中缓存，最多 64 条、复用 24 小时。归属地查询最多同时进行 3 个，收到限流响应时保留同一服务最晚的冷却截止时间。当前标签页的 `sessionStorage` 只记录提供商的重试时间，不写入 IP。打开新版页面时会清理旧版在 `localStorage` 中留下的归属地缓存。

国内端点把香港、澳门、台湾的地址写成“中国 香港 …”，页面按第二段识别，显示对应的旗帜和地区。归属地前显示国旗：国家代码取自 ipwho.is，或用浏览器的 `Intl.DisplayNames` 由国家名反查。系统能原生显示国旗 emoji 时（苹果、安卓等）直接使用；`app.js` 在第一次要显示国旗时用 canvas 检测（不占用启动时间），检测到不能显示时（主要是 Windows），才给页面加上 `flag-font` 类，启用站内托管的 Twemoji 国旗字体（`public/fonts/`，约 78 KB，来自 country-flag-emoji-polyfill，图形依 CC-BY 4.0 授权，© Twitter），其余设备不下载这个字体。国内 IPv6 主端点的 JSONP 在 `/probe/` 沙盒页中运行，只传回 IP；主页面的 CSP 不放行任何第三方脚本（统计脚本除外）。

页面跟随系统切换浅色和深色配色，并在系统要求减少动态效果时关闭动画。加载动画只在看得见的地方运行：加载画面期间和折叠面板里都不启动。折叠的 `<details>` 不更新内部样式，动画在那里既无法交给合成器，也会在该行检测完成后继续空转，每帧占用主线程。进度条用 `transform` 缩放而不是改宽度，同样交给合成器。

### 统计

正式站通过 `public/analytics.js` 接入 GA4 的 `ip0 Web` 数据流。站内统计入口异步加载，主界面无须等待它。标签仅在不含查询参数或片段的正式首页加载。优先等自动探测和复测结束，最长等 2.2 秒即启动一次页面统计。页面地址固定为正式首页，引荐地址只保留来源域名；检测结果不进入 Analytics 事件。Cloudflare Pages 自动注入的 Cloudflare Web Analytics 只在正常页面的 CSP 中放行。探测 iframe 通过 `Cache-Control: no-transform` 禁止边缘改写，只向它放开国内 IPv6 的 JSONP 地址，不放开统计脚本。如果线上仍在 `/probe/` 注入统计脚本，应在 Cloudflare Web Analytics 中仅排除探测页，保留首页统计。

### 分流诊断与 WebRTC

IPv4 卡片下方的“分流诊断”比较探测端点回显的地址，并列出落在 Google DNS 回显网段内的已测出口。两个出口的归属地都已知时，说明它们所在的国家或地区；同在一处的不同出口可能只是运营商的多个出口，不当作代理分流。IPv4 分了出口、IPv6 的国内和海外却是同一个出口（同一 /64）时给出提醒。三项 IPv6 都没有结果时，只说明没有检测到 IPv6，不标成错误。窄屏下可点击页首的概览跳到对应卡片。

WebRTC 由用户手动启用。同轮检测对每台 STUN 服务器共享一个 ICE 连接，将候选分别交给 IPv4 和 IPv6 行。卡片显示每个地址族首个匹配的地址。Firefox 126、Safari 14.1 之前的 `RTCIceCandidate` 没有 `type` 和 `address`，这时从候选行文本（`candidate:… <地址> <端口> typ srflx …`）中解析。分流诊断列表是读屏的礼貌播报区，只更新有变化的条目，避免每次都重读整张列表。诊断将这项观测与同地址族的网页出口比较，无法取得回显时显示“未验证”。

“复制全部”包含折叠项、完整 IP、归属地、时间、采样状态、失败原因和诊断。“脱敏复制”用同一份报告内稳定的代号代替地址和网段，省略时间、地点、来源和第三方返回的自由文本，两个出口是否同属一地只说异同。上一轮结果不会进入新报告，单项复制也会在等待时立即禁用。剪贴板不可用时，整页报告和单项地址都会提供已选中的文本。

### 首屏加载画面

`index.html` 内联了一段很小的样式和脚本，随 HTML 一起到达（gzip 压缩后约 9.6 KiB，一个 TCP 往返内）。外部样式表改为 `preload` 后由内联脚本挂上，不再阻塞首屏，所以打开页面先看到 ip0 标志、探测动画和加载进度，不会白屏。

进度只随真实步骤前进：HTML 到达、样式表加载完、五个脚本文件逐个加载完、`app.js` 建好卡片并开始检测（派发 `ip0:ready` 事件）。样式和脚本都就绪后，加载画面淡出，露出已经在检测的页面。超过 4 秒显示已等待的秒数，超过 15 秒或有文件加载失败时显示“重新加载”按钮。动画只用 CSS，系统要求减少动态效果时停用；配色跟随浅色和深色模式。禁用 JavaScript 时不显示加载画面，样式表由 `<noscript>` 加载。

修改内联的 `<style>` 或 `<script>` 后，要同步更新 `_headers` 里 `/` 和 `/index.html` 的 `style-src`、`script-src` 哈希，`node --test` 会检查。

### 旧浏览器与手机端

页面需要 Chrome/Edge 87+、Safari 和 iOS 14.1+、Firefox 79+，国内主流 Chromium 内核浏览器（微信 XWeb、QQ、UC 新版、华为、小米等）都在此范围内。内联脚本只用 Chrome 55、Safari 11 也能解析的语法（测试会检查它不含 `?.`、`??`、`??=` 和无参数 `catch`），并检查 `noModule`、`BigInt`、`replaceChildren`、`Promise.any`（与 `??=` 同期出现，可挡住 Firefox 78）和 `CSS.supports("inset", "0")`（Chrome 86、Safari 14.0 不支持，页面布局依赖它）：浏览器过旧时，加载画面改为提示升级或换用新版浏览器，不再一直转圈（加载画面自身的样式不用 `inset`，所以在这些浏览器上也能正常铺满），也不发提前探测请求；在微信、QQ、微博、支付宝、钉钉等内置浏览器里，提示点右上角菜单“在浏览器打开”。

手机端：`text-size-adjust` 阻止 iOS 横屏和部分安卓浏览器自动放大字号；按钮和链接去掉点按高亮，并用 `touch-action: manipulation` 消除旧 WebView 的点击延迟；悬停效果只在 `@media (hover: hover)` 下生效，点按后不会停留在悬停样式。

### 再次访问

首次打开时，白屏时间主要花在 DNS 解析、TCP 和 TLS 握手、等首字节上，页面代码改不了这一段。再次打开时由 `public/sw.js` 省掉它：

- 检测全部结束后，`app.js` 才注册 Service Worker，避免额外下载挤占测速。Service Worker 不接管当前页面。
- 它保存首页和首页引用的带版本号的脚本、样式。它会串行刷新，按文件名中的内容哈希核验脚本和样式；确认文档有主入口、样式、正文和结束标记，整套文件都核验并保存后才切换首页。文件名已带哈希，下载时先用浏览器 HTTP 缓存里的副本，摘要不符才绕过缓存重新下载。按需加载的测速模块核验后也存入，下次展开测速卡不必重新下载。重复取得同一版本不会淘汰上一版资源。缓存不可读时回退到网络，脚本和样式仍须通过摘要校验。
- 之后打开首页时直接用缓存画出页面，同时在后台取最新首页，下次打开生效。带查询参数的地址、`/probe/` 和其他站点的请求都不经过缓存，探测结果和延迟不受影响。
- 带内容指纹文件名的脚本和样式以 `immutable` 缓存一年，内容一变版本号就变。`/sw.js` 使用 `no-store` 禁止 HTTP 缓存，离线首页仍由已安装的 Service Worker 管理。全站发送 HSTS，再次输入不带 `https` 的地址时不用先跳转一次。

部署新版本后，已经访问过的浏览器第一次打开仍是旧版，再打开一次才是新版。

## 站点发现

正式首页的 canonical、`robots.txt`、`sitemap.xml` 和 `llms.txt` 都指向 `https://ip0.hackx64.eu.org/`。如果更换正式域名，记得同步更新这些文件以及分析和巡检的站点地址。`og.png` 是分享到聊天和社交软件时的预览图，`apple-touch-icon.png` 是添加到主屏幕时的图标。探测 iframe 使用 `X-Robots-Tag: noindex`，无需在 robots.txt 禁止抓取它。

不存在的路径返回静态的 `404.html`（404 状态、`noindex`、不含脚本）。没有它时 Cloudflare Pages 会对任意路径返回首页，而首页的 CSP 只配置在 `/` 和 `/index.html` 上，这些副本既没有 CSP 也没有 `frame-ancestors`，可被其他站点嵌入。全站另设 `X-Frame-Options: SAMEORIGIN` 作为兜底。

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

上线后用 `curl -sSI https://ip0.hackx64.eu.org/sw.js` 核对正式域名的 `Cache-Control` 含 `no-store` 和 `max-age=0`。自定义域名曾将单独的 `no-cache` 改写为 `max-age=14400`，预览站无法发现这个差异。若仍出现正数 TTL，仅针对该主机的 `/sw.js` 检查 CDN 缓存规则和浏览器 TTL。

修改 `public/` 下的文件后运行：

```sh
node scripts/stamp.js
```

脚本按依赖顺序生成 `public/assets/<文件名>.<内容哈希>.js/css`，更新 HTML 及模块引用，保留之前发布的指纹文件供旧页面过渡。将新生成的指纹文件与源码一起提交；`node --test` 会在引用或资源过期时失败。浏览器重新验证并取得新 HTML 后，会按新的版本号下载脚本和样式。Cloudflare Pages 默认以 `max-age=0, must-revalidate` 提供 HTML。自定义域名的缓存规则可能覆盖默认值，生产域名应让浏览器遵守源站 HTML 缓存头。

也可以在 Cloudflare Pages 的构建设置里把构建命令设为 `node scripts/stamp.js`。修改 `public/probe/index.html` 的内联脚本时，同步更新 `_headers` 中 `/probe/` 的脚本哈希（`npm test` 会检查）。只有内容指纹目录内的脚本和样式使用 `immutable` 长期缓存。

## 端点巡检

`.github/workflows/endpoints.yml` 每天运行 `node scripts/check-endpoints.js`，逐个请求探测和归属地端点，检查 HTTP 状态、按请求来源校验跨域许可头，并验证回显 IP 的地址族。巡检会尝试 IPv6-only 端点并按 IPv4、IPv6 分别发送标准 STUN Binding 请求。运行器无对应网络或无法确认该地址族的 UDP 通路时标记“未验证”，不等同于通过或服务故障。双栈 HTTPS 单次只验证实际返回的地址族。`myip.ipip.net` 是国内两行共用的备用来源，跨域许可可能因网络而异。区域端点不可达、或收到不带跨域头的非回显页面时记为“未验证”。有效回显却缺少跨域头、回显格式错误或出现特殊用途地址均记为异常。巡检记录实际请求耗时，达到浏览器的 10 秒上限就按超时处理。发现异常时自动开一个 issue，已有未关闭的同名 issue 时改为追加评论。也可以在 Actions 页面手动运行。

## 测试

```sh
node --test
npm ci
npx playwright install chromium
npm run test:browser
```

测试需要 Node.js 22 或更新版本。Node 测试覆盖解析、探测调度、CSP 和资源哈希。Chromium 测试使用模拟端点，验证重试、缓存过期、首轮完成状态、沙盒测速和统计加载。GitHub Actions 在每次推送和拉取请求时运行两组测试；另以 WebKit 跑测速卡、加载失败恢复和沙盒探测的浏览器用例。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。

## 按需网络测速

首页各测速卡默认折叠。测速控制模块 `speed.js` 在首次展开测速卡时才由 `app.js` 动态加载，加载前“开始测速”保持禁用；加载失败时可在卡内重试加载组件，无需刷新页面。未打开测速卡的访客不会下载或执行它。展开不启动测试，不下载第三方测速引擎，也不连接测速服务。一次只运行一项；收起卡片、离开页面或页面切到后台都会停止，手机切到后台时 JS 会被挂起，继续测会得到偏低的结果。进度按真实阶段推进，不展示猜测的剩余时间。开始时的流光仅表示连接活动；实线与信号图在收到真实样本后推进。某阶段等待较久时显示说明，不改动进度；系统开启减少动态效果后不播放动画。统计与原有 IP 检测不读取测速结果。

- **Cloudflare**：使用本地托管的 `@cloudflare/speedtest@1.17.0`（MIT），通过官方边缘端点测下载、上传、空载和负载延迟。SDK 只用持续 250 ms 以上的传输计算负载延迟，缺少相关指标时显示“—”。仅在存在短传输样本且没有请求错误时提示传输太短。SDK 报告请求失败或提前结束时，有效结果标记为部分完成。实时曲线和 SDK 汇总一样，忽略短于 10 ms 的请求。关闭 SDK 日志端点，不测丢包。单次配置总负载约 60.4 MB，不含协议开销；有单请求和整轮时限。不代表接入线路峰值。阶段进度和实时读数来自 SDK 回调，不用估算秒数伪装进度。
- **M-Lab NDT7**：使用本地托管的 `@m-lab/ndt7@0.1.5`（Apache 2.0）。访客明确同意数据政策后才向 Locate v2 选点并通过 WSS 测速。M-Lab 将公开保存连接公网 IP 和结果，本站不留同意记录；每次开始前须单独同意。上传优先展示服务端应用层确认的有效样本；若服务端没有返回该指标，采用官方客户端扣除 WebSocket 缓冲区后的速率并标注“浏览器侧估算”。`ip0-worker-v7.js` 会在联系 M-Lab 前检查浏览器是否支持嵌套 worker。连接或传输看门狗超时会返回非零码。若收到关闭消息但客户端末次样本不足 8 秒，也按不完整处理。某个方向中途断开、没有完成回调时，优先保留已取得的服务端上传读数，否则采用该方向最后一次实时读数，并标为部分完成。整轮时限 55 秒（每个方向最多 10 秒连接加 12 秒看门狗，另加选点时间）；到时限时保留已显示的数值，按部分完成结束。旧版 worker 文件仍保留，供部署前打开的页面使用。

依赖版权声明随文件部署在 `public/vendor/`。NDT7 三个上游脚本原样保留。`scripts/stamp.js` 从 `ndt7.js` 生成 `ndt7-ip0-v7.js`，只将连接和传输两处计时器的返回码从 0 改为 3。外层 `ip0-worker-v7.js` 管理结果和终止。Cloudflare SDK 分发包用 esbuild 0.27.7 以 `--target=safari14,chrome86,firefox79 --supported:destructuring=true --format=esm --minify` 转成兼容浏览器的模块。esbuild 只转换语法、不补内置函数，`speed.js` 在导入前补上分发包用到的 `Object.hasOwn`（Chrome 93、Safari 15.4、Firefox 92 才有），并为缺少 `nextHopProtocol` 的浏览器补一个空值。测速界面和 Cloudflare SDK 的加载各有 8 秒时限。失败后可在当前页重试；动态导入失败会被浏览器记住，重试使用带 `?retry=` 的地址。超时后仍在下载的模块与新尝试共用一个等待窗口，任一成功即可恢复，全部失败或本轮超时才提示重试。更新 vendor 时保留旧的带版本号路径，以供仍在用上一版首页的浏览器。
