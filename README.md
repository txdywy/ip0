# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

页面仿照 ip111.cn 的三栏结构，主区域只显示 IPv4，IPv6 结果折叠在下方，展开后查看。

| 界面项目 | IPv4 请求 | IPv6 请求 |
| --- | --- | --- |
| 从国内测试 | `uapis.cn/api/v1/network/myip`，备用 `myip.ipip.net/json` | `ipv6.testipv6.cn/ip/`，备用 `myip.ipip.net/json` |
| 从海外测试 | `api.ipify.org`，备用 `api-ipv4.ip.sb` | `api6.ipify.org`，备用 `api-ipv6.ip.sb` |
| 从 Google 测试 | `dns.google/resolve`，备用 `8.8.8.8`、`8.8.4.4` | `dns.google/resolve`，备用 `dns64.dns.google` 的 `/resolve` 和 `/dns-query` |
| 更多检测 · AWS | `checkip.amazonaws.com`，备用 `checkip.global.api.aws` | `checkip.global.api.aws` |
| 更多检测 · WebRTC | STUN `stun.cloudflare.com:3478`，备用 `stun.l.google.com:19302` | 同左 |
| 更多检测 · Cloudflare | `1.1.1.1/cdn-cgi/trace`，备用 `1.0.0.1`，最后退到 `ipv4.cloudflare-dns.com` | `[2606:4700:4700::1111]/cdn-cgi/trace`，备用 `[2606:4700:4700::1001]`，最后退到 `ipv6.cloudflare-dns.com` |

“更多检测”是第二个折叠面板，AWS、Cloudflare 和 WebRTC 各一张卡片，卡内分 IPv4、IPv6 两行。AWS 和 Cloudflare 与主检测同时开始，各自显示完成状态。WebRTC 默认不发出请求；手动启用后仅在当前页面生效，第三方 STUN 服务会看到 UDP 链路的出口 IP。AWS 使用的 `checkip.amazonaws.com` 只有 A 记录，`checkip.global.api.aws` 是双栈端点。双栈端点回显 IPv4 时，IPv6 行标为“IPv6 未验证”。

Cloudflare 优先按 IP 地址访问公共 DNS 的 trace 页面。按 IP 地址访问会跳过域名解析，仍可能经过按 IP 分流或全局代理。CSP 的来源语法无法写 IPv6 字面量，四个 IP 地址由 `/probe/` 的沙盒 iframe 请求。iframe 只访问允许列表中的 trace 地址，按主页面的指令逐次测速。iframe 有 5 秒就绪时间，请求超时从就绪后开始计时。两个 IP 都失败后才尝试同地址族的域名，并在行内标注。Cloudflare 行还显示接入节点、WARP 和 Zero Trust 网关状态。

端点配置在 `public/endpoints.js`，响应解析在 `public/lib.js`，请求调度在 `public/probe-runner.js`，页面逻辑在 `public/app.js`。

### 探测流程

- 主检测有六行；“更多检测”默认运行四行，启用 WebRTC 后运行六行。每行只接受对应地址族的结果。
- 每行先请求主端点。当前端点失败或 2.5 秒未响应时尝试下一个，最先取得有效回显的结果生效。HTTP 请求与归属地查询超时为 10 秒，STUN 超时为 5 秒。Cloudflare 域名备用端点会等待前两个 IP 端点都失败。
- `dns.google` 和 `myip.ipip.net` 同时有 A 和 AAAA 记录。同一轮检测共用双栈请求，回显计入匹配的地址族。两行都已取得结果时，会取消仍在等待的共享请求。
- 行内标明使用的备用端点及此前尝试的状态。网络失败会附上耗时。
- 每张卡片的重试按钮只重新检测当前卡片。顶部“重新检测”在主区域完成后恢复可用，“更多检测”仍在运行时会先完成原来的请求，再补测最新一轮。诊断和复制报告不会混用不同轮次的结果。
- 国内 IPv6 主端点是 JSONP，脚本加载失败时沙盒 iframe 会立即回报。
- 延迟标签显示首次请求耗时。复测回显与首次一致时，同时显示复测耗时。首次和复测都可能包含 DNS 解析、握手和代理转发。国内 IPv6 主端点和计量端点 `uapis.cn` 只取一次样本。

- 首次检测不等模块脚本：`index.html` 的内联脚本在 HTML 到达时就向各行第一个 JSON/文本端点发出请求（`window.ip0Early`），`app.js` 加载后直接接手这些结果与计时，之后的重试和复测照常请求。每个提前请求从发出时计时，10 秒会实际取消；备用端点胜出时取消仍在进行的请求。内联列表须与 `endpoints.js` 一致，测试会检查。
- 所有检测中的行共用一个 250 ms 计时器刷新耗时，减少低端手机上的样式重算和布局。

### Google 网段

“从 Google 测试”查询 `o-o.myaddr.l.google.com` 的 TXT 记录。Google 权威 DNS 回显它从 Google Public DNS 收到的 EDNS 客户端前缀，页面按实际前缀长度显示，常见为 IPv4 /24 和 IPv6 /56。长度为零的前缀表示没有可比较的网段。页面会按国内、海外两栏的当前 IP 更新匹配提示。

第三栏还提供 Google 官方 Browserinfo 链接，由 Google 页面显示它收到的完整 HTTPS 出口 IP。Browserinfo 的响应缺少跨域许可，页面也限制跨站嵌入。

ip111.cn 的谷歌栏嵌入的 `sspanel.net/ip.php` 校验来源，其他站点无法调用，所以没有采用。第三方接口的跨域策略和服务区域可能变化。

### 归属地与国旗

内网、CGNAT、代理 fake-ip 常用地址、文档示例地址等特殊地址直接标注类型。其余地址使用探测端点自带的归属地，或发给免费 IP 数据库 `ipwho.is` 查询，失败时改用 `api.ipapi.is`。Google 栏按网段首地址查询。结果只在当前页面的内存中缓存，最多 64 条、复用 24 小时。打开新版页面时会清理旧版在 `localStorage` 中留下的归属地缓存。

归属地前显示国旗：国家代码取自 ipwho.is，或用浏览器的 `Intl.DisplayNames` 由国家名反查。系统能原生显示国旗 emoji 时（苹果、安卓等）直接使用；`app.js` 用 canvas 检测到不能显示时（主要是 Windows），才给页面加上 `flag-font` 类，启用站内托管的 Twemoji 国旗字体（`public/fonts/`，约 78 KB，来自 country-flag-emoji-polyfill，图形依 CC-BY 4.0 授权，© Twitter），其余设备不下载这个字体。国内 IPv6 主端点的 JSONP 在沙盒 iframe 中运行，只传回 IP。

页面跟随系统切换浅色和深色配色，并在系统要求减少动态效果时关闭动画。

### 统计

正式站通过 `public/analytics.js` 接入 GA4 的 `ip0 Web` 数据流。标签仅在不含查询参数或片段的正式首页加载，并等待进行中的探测和复测结束。引荐地址只保留来源域名。检测结果不进入 Analytics 事件。Cloudflare Pages 自动注入的 Cloudflare Web Analytics 只在正常页面的 CSP 中放行。探测 iframe 通过 `Cache-Control: no-transform` 禁止边缘改写，不向它放开第三方脚本。如果线上仍在 `/probe/` 注入统计脚本，应在 Cloudflare Web Analytics 中仅排除探测页，保留首页统计。

### 分流诊断与 WebRTC

IPv4 卡片下方的“分流诊断”比较探测端点回显的地址，并列出落在 Google DNS 回显网段内的已测出口。窄屏下可点击页首的概览跳到对应卡片。

WebRTC 通过 Cloudflare 或 Google 的 STUN 服务按地址族采集回显，卡片显示每个地址族首个匹配的地址。诊断将这项观测与同地址族的网页出口比较，无法取得回显时显示“未验证”。

“复制结果”把当前各行的状态、归属地、耗时、失败原因和诊断整理成纯文本。剪贴板不可用时，整页报告和单项地址都会提供已选中的文本。

### 首屏加载画面

`index.html` 内联了一段很小的样式和脚本，随 HTML 一起到达（压缩后约 6 KB，一个 TCP 往返内）。外部样式表改为 `preload` 后由内联脚本挂上，不再阻塞首屏，所以打开页面先看到 ip0 标志、探测动画和加载进度，不会白屏。

进度只随真实步骤前进：HTML 到达、样式表加载完、四个脚本文件逐个加载完、`app.js` 建好卡片并开始检测（派发 `ip0:ready` 事件）。样式和脚本都就绪后，加载画面淡出，露出已经在检测的页面。超过 4 秒显示已等待的秒数，超过 15 秒或有文件加载失败时显示“重新加载”按钮。动画只用 CSS，系统要求减少动态效果时停用；配色跟随浅色和深色模式。禁用 JavaScript 时不显示加载画面，样式表由 `<noscript>` 加载。

修改内联的 `<style>` 或 `<script>` 后，要同步更新 `_headers` 里 `/` 和 `/index.html` 的 `style-src`、`script-src` 哈希，`node --test` 会检查。

### 再次访问

首次打开时，白屏时间主要花在 DNS 解析、TCP 和 TLS 握手、等首字节上，页面代码改不了这一段。再次打开时由 `public/sw.js` 省掉它：

- 检测全部结束后，`app.js` 才注册 Service Worker，避免额外下载挤占测速。Service Worker 不接管当前页面。
- 它保存首页和首页引用的带版本号的脚本、样式。它会串行刷新，按文件名中的内容哈希核验脚本和样式；整套文件都核验并保存后才切换首页。刷新失败时保留上一套离线页面。
- 之后打开首页时直接用缓存画出页面，同时在后台取最新首页，下次打开生效。带查询参数的地址、`/probe/` 和其他站点的请求都不经过缓存，探测结果和延迟不受影响。
- 带内容指纹文件名的脚本和样式以 `immutable` 缓存一年，内容一变版本号就变；`sw.js` 以 `no-cache` 提供。全站发送 HSTS，再次输入不带 `https` 的地址时不用先跳转一次。

部署新版本后，已经访问过的浏览器第一次打开仍是旧版，再打开一次才是新版。

### 多语言

界面支持简体中文、繁體中文、English、日本語和한국어，文案集中在 `public/i18n.js`。语言按以下顺序决定：`?lang=` 参数 → 用户在页头下拉框保存的选择（localStorage `ip0:lang`）→ 浏览器偏好语言（`zh-Hant`、`zh-TW`、`zh-HK`、`zh-MO` 归为繁体，其余 `zh*` 归为简体），都不匹配时用英文。内联脚本在任何模块加载前选定语言并设置 `<html lang>`，加载画面因此也使用该语言；`app.js` 在加载画面退场前把带 `data-i18n` 的静态文字换成对应语言，不会先闪出中文。切换语言会重新加载页面，让检测结果、归属地和报告都使用同一种语言。

- 列表用 `Intl.ListFormat` 按语言习惯连接（如“国内和海外”“China and Overseas”）。
- 归属地向 ipwho.is 传入对应语言：简体中文用 `zh-CN`，日文用 `ja`，繁体中文和韩文用英文地名，避免繁体界面出现简体字。国内接口自带的简体中文归属地只在简体中文界面中使用。
- 字体按语言优先选用各自的系统字体（PingFang SC/TC、Hiragino、Apple SD Gothic Neo、微软雅黑/正黑、Malgun Gothic、Noto Sans CJK 等），`lang` 属性让浏览器为同一个汉字选用对应地区的字形。
- `index.html` 和 `sitemap.xml` 为每种语言提供 `hreflang` 链接。
- 新增文案时，五种语言都要补齐；`tests/i18n.test.js` 会检查键和占位符是否一致、页面和脚本引用的键是否存在、英文里没有中文、繁体里没有常见简体字，以及内联脚本与 `pickLocale` 的选择结果是否一致。

### 浏览器与设备兼容

页面模块需要 Chrome/Edge 86+、Safari 和 iOS 14+、Firefox 79+，国内主流的 Chromium 内核浏览器（微信 XWeb、QQ、UC 新版、华为、小米、vivo、OPPO）都在此范围内。内联脚本只用 Chrome 55、Safari 11 也能解析的语法，并检查 `noModule`、`BigInt` 和 `replaceChildren`：浏览器过旧时，加载画面会改为提示升级或换用新版浏览器；在微信、QQ、微博、支付宝、钉钉等内置浏览器中，会引导用户点右上角菜单“在浏览器打开”。

- 禁止 iOS 横屏和部分安卓浏览器自动放大字号（`text-size-adjust`），去掉点按高亮，并用 `touch-action: manipulation` 消除旧 WebView 的点击延迟。
- 悬停效果只在支持悬停的设备上生效（`@media (hover: hover)`），手机上点按后不会停留在悬停样式。
- Windows 高对比度模式下状态标签保留边框；打印时隐藏按钮并展开折叠面板。
- 语言选择使用原生 `<select>`，手机上弹出系统自带的选择器。

`playwright.config.js` 把 `tests/compat.spec.js` 分别放在桌面 Chrome、Firefox、Safari（WebKit），iPhone 13、iPhone SE（320 px 宽）、iPad（WebKit），以及 Pixel 7、Galaxy S8（Chromium）上运行，逐一检查五种语言的渲染、语言切换与记忆、按浏览器语言自动选择、无横向滚动、触控目标不小于 24 px，以及旧浏览器和微信内置浏览器的提示。CI 会安装三种浏览器引擎并运行全部组合。

## 站点发现

正式首页的 canonical、`robots.txt`、`sitemap.xml` 和 `llms.txt` 都指向 `https://ip0.hackx64.eu.org/`。如果更换正式域名，记得同步更新这些文件以及分析和巡检的站点地址。探测 iframe 使用 `X-Robots-Tag: noindex`，无需在 robots.txt 禁止抓取它。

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

脚本按依赖顺序生成 `public/assets/<文件名>.<内容哈希>.js/css`，更新 HTML 及模块引用，保留之前发布的指纹文件供旧页面过渡。将新生成的指纹文件与源码一起提交；`node --test` 会在引用或资源过期时失败。浏览器重新验证并取得新 HTML 后，会按新的版本号下载脚本和样式。Cloudflare Pages 默认以 `max-age=0, must-revalidate` 提供 HTML。自定义域名的缓存规则可能覆盖默认值，生产域名应让浏览器遵守源站 HTML 缓存头。

也可以在 Cloudflare Pages 的构建设置里把构建命令设为 `node scripts/stamp.js`。修改国内 IPv6 的 JSONP 回调源码时，同步更新 `app.js` 和 `_headers` 中的回调哈希。只有内容指纹目录内的脚本和样式使用 `immutable` 长期缓存。

## 端点巡检

`.github/workflows/endpoints.yml` 每天运行 `node scripts/check-endpoints.js`，逐个请求探测和归属地端点，检查 HTTP 状态、按请求来源校验跨域许可头，并验证回显 IP 的地址族。巡检会尝试 IPv6-only 端点并按 IPv4、IPv6 分别发送标准 STUN Binding 请求。运行器无对应网络或无法确认该地址族的 UDP 通路时标记“未验证”，不等同于通过或服务故障。双栈 HTTPS 单次只验证实际返回的地址族。发现异常时自动开一个 issue，已有未关闭的同名 issue 时改为追加评论。也可以在 Actions 页面手动运行。

## 测试

```sh
node --test
npm ci
npx playwright install chromium firefox webkit
npm run test:browser
npm run test:compat
```

测试需要 Node.js 22 或更新版本。Node 测试覆盖解析、探测调度、CSP、资源哈希和多语言文案。Chromium 测试使用模拟端点，验证重试、缓存过期、首轮完成状态、沙盒测速和统计加载。兼容性测试在三种浏览器引擎和多种手机、平板配置上检查五种语言的界面。GitHub Actions 在每次推送和拉取请求时运行全部测试。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。
