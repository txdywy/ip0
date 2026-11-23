# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

| 界面项目 | IPv4 请求 | IPv6 请求 |
| --- | --- | --- |
| 国内出口 | `uapis.cn/api/v1/network/myip` | `ipv6.testipv6.cn/ip/` |
| 普通海外出口 | `api.ipify.org/?format=json` | `api6.ipify.org/?format=json` |
| 代理分流参考 | `ipinfo.io/json` | `v6.ipinfo.io/json` |
| Google 连通性 | `ipv4.google.com` 的 PNG 资源 | `ipv6.google.com` 的 PNG 资源 |

六路 IP 探测并行发出，每行只接受匹配的地址族。国内两路均可回退到 `myip.ipip.net/json`，普通海外两路可回退到各自的 IP.SB 专用端点。页面显示实际响应的域名。国内 IPv6 主端点的 JSONP 在沙盒 iframe 中运行，只传回 IP。第三栏的 IP 取自 IPinfo，Google 两路资源加载状态单独显示。第三方接口的跨域策略和服务区域可能变化。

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
