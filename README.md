# ip0 出口 IP 检测

静态页面从访客浏览器直接发起探测。无需 Worker、Pages Functions、构建依赖或 API 密钥。

| 界面项目 | 浏览器请求 | 结果 |
| --- | --- | --- |
| 国内出口 | `uapis.cn/api/v1/network/myip`，失败后试 `myip.ipip.net/json` | 实际响应的探测域名所见的公网 IP、地址族及归属地 |
| 普通海外出口 | `api64.ipify.org/?format=json` | ipify 所见的公网 IP 和地址族 |
| 代理分流参考 | `ipinfo.io/json` | IPinfo 所见的公网 IP、地址族及归属地 |
| Google 连通性 | `www.google.com` 上的 PNG 资源 | 指定资源能否加载 |

第三栏的 IP 取自 IPinfo，Google 资源加载状态单独显示。如何处理这两个域名取决于访客的代理配置。大陆栏切换到备用端点时也会显示实际域名，便于核对规则。第三方接口的 CORS、访问策略和服务区域可能变化。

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

端点配置在 `public/app.js`。更换域名时，同步更新 `public/_headers` 的 CSP 和页面初始链接。

## 分流验收

在同一台大陆客户端分别使用直连、规则分流和全局代理打开页面。把每栏 IP 与同一浏览器直接打开该栏链接的结果对照，记录实际命中的分流规则、地址族以及备用端点是否启用。
