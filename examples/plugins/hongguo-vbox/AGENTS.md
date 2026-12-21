# 插件仓库 AI 规则

本仓库（`examples/plugins/hongguo-vbox`）是 VBox 应用型插件 `com.example.hongguo-vbox`（红果短剧解析）。
VBox 宿主把插件作为静态 HTML 应用运行在沙箱 iframe（`sandbox="allow-scripts"`，不透明源）中。

## 必读

- `src/docs/plugins/spec.md`（VBox 仓库内，插件规范，最高优先级）
- `src/docs/plugins/vbox-api.d.ts`（唯一 API 类型来源，已复制到 `src/vbox-api.d.ts`）
- `src/docs/plugins/manual.md`（Vite / 主题 / 播放 / 下载 / 存储示例）
- `src/docs/plugins/ai-development.md`（完整开发规范与本文件模板）
- 本目录的 `THIRD_PARTY_NOTICES.md`（上游 GPL-3.0-only 来源与端口说明）

如果这些文件不在仓库内，先向用户索要最新版本；不要凭记忆写 API。

## 硬性规则

- 仅使用 `window.vbox` 的 API；禁止 `fetch` / XHR / WebSocket / EventSource / sendBeacon、`localStorage` / `sessionStorage` / IndexedDB / `document.cookie`、`eval` / `new Function` / WASM / Worker、远程 CDN / 字体 / 图片、`<iframe>` / `<embed>` / `<object>` 登录页。
- 网络只用 `vbox.net.request`（经 `src/vbox-client.ts` 适配器注入协议层）；不直接发 HTTP。协议层只发送业务必需的协议头，绝不发送 `Host` / `Cookie` / `Content-Length` / `Connection` / `Proxy-Authorization` / `Transfer-Encoding` / `Upgrade` 等禁止头。
- 协议加密原语只用宿主注入的同步 `window.vbox.crypto`（经 `src/protocol/crypto.ts` 门面）：`Buffer`、哈希、AES-CBC、gzip、随机数、base64/hex、`parseExactJSON`。`src/` 中禁止再引入 `buffer` / `@noble/*` / `fflate`；它们仅可作为 `tests/node-host-crypto.ts` 的测试依赖。
- 使用 `crypto` 能力前先用 `vbox.supports('crypto')` / `vbox.crypto` 判空；缺失时禁用解析并提示升级 VBox，不得静默退回 bundler 内加密库。
- 不读取、写入或伪造 Cookie / 令牌 / 密码（仅由宿主 `vbox.auth` 管理隔离 Cookie 容器并按清单受控桥接），不绕过登录、验证码、风控、DRM 或付费墙；匿名设备注册仅用于普通匿名解析。
- 下载只用 `vbox.download`；存储只用 `vbox.storage`（`hongguo.state.v1` 只保存视频 ID、模式、清晰度摘要等非敏感元数据，不保存播放地址或密钥；`hongguo.identity.v1` 只保存匿名设备注册返回的 `deviceID` / `installID` / `cdid` / `egdi` 以跨会话复用身份，不保存任何 Cookie、登录令牌、播放地址或密钥）。
- 宿主 SDK 已提供的 `media.image` / `media.stream`、`auth.openLogin/status/logout` 与清单 `auth.cookieBridge`、以及播放/下载的 CENC `decryptKey` 可直接使用；需要新能力时先在 VBox 宿主 SDK 补全并测试，不在插件中绕过。
- 不依赖 VBox 内部 CSS / 组件；UI 组件优先使用随包打包的 Element Plus（`src/main.ts` 引入 `element-plus/dist/index.css`，插件在 `:root` 用 VBox token 映射 `--el-*`），图标用自建内联 SVG（`src/components/AppIcon.vue`）；所有样式只用 VBox 主题 token（`--surface-*`、`--text-*`、`--accent*`、`--fs-*`、`--radius-*` 等），页面根节点保持透明，不使用远程字体 / CDN。
- 清单权限最小化：`net`、`media`、`player`、`download`、`storage`、`auth`（`media`/`auth` 供后续页面与登录使用，不调用未使用的能力）；`net` 逐主机列出，禁止裸 `*` 宽泛通配，CDN 仅用必要的子域通配并写明理由。
- `filters`、`player.surface` 是规划能力，不要调用；`player.embed` 需先用 `vbox.supports()` 检测并在不支持时降级为 `vbox.player.play(source)` 覆盖层播放，不要调用 `vbox.player.mount`。`decryptKey` 随播放源或下载请求传给宿主，用于 CENC（AES-128-CTR）加密 MP4 的本地解密；不要宣称支持 HLS/DRM 加密流。
- 使用 hash 路由与 `base: './'`；Vue 只用预编译 SFC（`<script setup lang="ts">`），不使用运行时模板编译。
- 所有监听 / 定时器 / 观察者 / 播放句柄 / 下载订阅在卸载时清理（`src/App.vue` 的 `cleanup()`）。
- 交付前运行 `npm test`、`npm run build`、`node tests/audit-dist.mjs`，并按 `ai-development.md` 第 5 节自查；`.vboxpkg` 只包含根目录 `plugin.json` 与 `dist/`，不包含测试、fixture、mock、源码或 source map。
- 汇报时写明实际验证范围与未验证项（真实 VBox 宿主安装/运行）。

## 本地命令

```powershell
npm install
npm test                    # 离线单测（经 Node 侧 vbox.crypto 注入；协议 23 项 + 适配/历史 9 项 + API 契约 10 项 + 推荐 6 项 + 搜索/详情 7 项 + 账号 5 项 + 观看历史 4 项 + 评论/弹幕 5 项，共 69 项，不访问网络）
npm run build               # vue-tsc 类型检查 + Vite 构建到 dist/
node tests/audit-dist.mjs   # 构建产物安全审计（禁用 API / 远程资源 / 绝对路径 / source map）
npm run package             # 生成仅含 plugin.json + dist/ 的 hongguo-vbox-1.0.0.vboxpkg
npx tsx tests/live-probe.ts # 可选：真实上游接口探活，会访问公网并触发匿名注册，勿频繁运行
```

## 目录说明

- `src/protocol/`：协议端口（签名、推荐 / 通用 App 签名 `recommend-sign.ts`、设备注册、模型解析、降级编排）；不直接操作 DOM，网络与加密原语分别经注入的 `HttpFn` 与 `host-crypto.ts` 读取宿主能力。
- `src/api/`：业务接口契约层（首页推荐 / 续刷、搜索、详情、账号、历史、收藏 / 点赞、评论 / 弹幕与写操作）；只构造请求描述与归一化解析，不直接发请求。
- `src/services/`：`recommend.ts`（首页推荐编排）、`search.ts` / `detail.ts`（M2 搜索与剧集详情：签名请求、未签名回退、分页游标）、`account.ts`（M3 账号资料 / 统计、收藏、点赞与写操作）、`app-request.ts`（App 端点签名请求公共封装，支持校验信封与原始 JSON 解析）、`history-sync.ts`（M4 云端观看历史与播放进度上报）、`comments.ts` / `danmaku.ts`（M5 分集评论 / 弹幕窗口与发布）、`app-response.ts`（响应校验与友好错误）。
- `src/vbox-client.ts`：`window.vbox.net.request` → 协议层 `HttpFn` 适配器与错误码映射；`Buffer` 来自 `src/protocol/crypto.ts` 的宿主 SDK 门面。
- `src/App.vue`：应用壳（hash 路由、顶部品牌与导航、窄屏底部固定导航、页面切换与 `hashchange` 清理）；`src/pages/` 为首页推荐 / 搜索 / 剧集详情 / 解析 / 历史与下载 / 我的（宿主登录与收藏点赞）；`src/components/` 为 `AppIcon` 内联 SVG 与 `MediaCover` 图片代理组件。
- `src/styles.css` / `src/history.ts` / `src/format.ts`：VBox 主题 token 样式（含 Element Plus 变量映射）、本机历史与展示辅助。
- `src/vbox-api.d.ts`：VBox SDK 类型声明（不可在此文件臆造 API）。
- `tests/`：离线协议 / API 契约 / 推荐 / 搜索与详情 / 账号 / 观看历史 / 评论与弹幕服务测试、`node-host-crypto.ts`（Node 侧 `vbox.crypto` 测试实现）、fixture（含 `fixtures/api/`）、可选真实探活、dist 审计脚本；不会进入 `.vboxpkg`。
- `plugin.json`：VBox 插件清单；`.vboxpkg` 根目录同时包含它和 `dist/`。
