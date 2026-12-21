# 红果短剧（VBox 插件）

VBox 应用型插件，插件 id：`com.example.hongguo-vbox`。提供与 VBox 主题统一的沉浸式短剧应用：打开即全屏播放随机推荐短剧，上下滑动切换推荐剧，顶部分类文字 tab（推荐 / 真人剧 / 漫剧），分类封面墙点击直达播放，左上搜索、右上我的，右侧点赞 / 收藏 / 评论 / 声音，左下标题简介与选集，鼠标移入选集行展开播放控件（上一集/下一集、暂停、进度、静音、音量、清晰度、宿主滤镜、连播），并保留宿主登录、收藏点赞、历史续播、下载与按视频 ID 解析工具。

协议算法与端点收集自公开上游客户端实现（见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)），以纯浏览器兼容 TypeScript 端口到插件中。全部网络请求通过 `window.vbox.net.request` 发出；哈希、AES-CBC、gzip、随机数、Buffer 与精确 JSON 解析等同步加密原语通过 VBox SDK 的 `window.vbox.crypto`（`vbox.supports('crypto')`）执行，插件运行包不再打包 `@noble/*`、`fflate`、`buffer` 等算法库。

## 功能

- **沉浸式首页（默认 `#/home`）**：视频通过 `vbox.player.play(source, { element })`（`player.embed`）铺满插件 iframe；不提供插件自带的顶部品牌栏或底部导航，顶部只保留左上「搜索」、中间文字分类 `推荐 / 真人剧 / 漫剧`、右上「我的」。
  - `推荐`：首次加载推荐流后随机打乱并从一部短剧开始自动播放；竖向 `scroll-snap` 视频流支持鼠标滚轮、按住拖拽、触屏滑动与键盘上下键切换下一部推荐短剧，接近末尾时自动加载下一页。
  - `真人剧 / 漫剧`：显示该分类剧情封面墙（封面经 `vbox.media.image` 代理并内存缓存，上游签名 `fqnovelpic.com` 的 `/novel-pic/` HEIC 封面规范化为 `p3-novel.byteimg.com` 公开 JPEG，未知 HEIC 丢弃）；点击封面进入同一套沉浸播放，上下滑继续切换该分类短剧；再次点击当前分类 tab 可回到封面墙。
  - 右侧互动栏：点赞、收藏、评论（右侧评论/弹幕抽屉）、静音/声音；登录后调用现有账号接口并更新状态，未登录时引导到「我的」登录。
  - 左下信息区：标题、简介（两行截断）、题材标签、集数与 `选集` 行；鼠标移入信息/选集行展开玻璃质感控制条（离开后延迟收起），触屏设备常显控制条。
  - 选集面板：沿用 VBox 现有选集网格交互（当前集高亮并自动滚入可视区），支持集数分段自动换行与滚动；点击集数当场切换并停止旧播放句柄。
  - 播放控件：上一集/下一集、播放/暂停、进度条拖动跳转、静音、音量滑杆、清晰度切换、连播开关、滤镜入口。默认优先 H.264 / 最高清晰度，已解析集数与地址做内存缓存。
  - 滤镜：接入宿主 `vbox.filters`（`list()` / `apply(packIds)` / `clear()`），列出已安装的 GLSL 着色器、FFmpeg lavfi 滤镜、组合包（按包名、类型、描述分组，禁用的包不可选），切换分集/清晰度后自动重新应用所选滤镜，离开页面时清理；宿主无 `filters` 能力或无滤镜包时显示说明，不伪造功能。
  - 续播：进入短剧默认从第 1 集开始；若本地观看记录 `hongguo.watch.v1` 或登录后的云端观看历史存在该剧的播放节点（集数与秒数），从历史节点继续播放；播放中约每 8 秒保存本地节点，暂停 / 切集 / 结束 / 离开时立即保存，登录后同时上报云端进度。
  - 评论与弹幕：右侧抽屉分为「评论」与「弹幕」；登录后加载当前分集评论（游标分页、加载更多、发布、点赞）、发送弹幕（1–50 字，取当前播放位置并处理冷却）并读取弹幕窗口在画面上叠加滚动弹幕；未登录显示登录提示。
- **搜索（`#/search`）**：使用匿名身份发起已签名 App 搜索请求（`/reading/bookapi/search/tab/v`，分页游标 `offset` / `passback` / `search_id`，最多 12 页），签名不可用、被拒或空响应时回退未签名 `reading.snssdk.com` 搜索；结果以短剧卡片展示（封面、标题、标签、简介、集数、播放量），点击整张卡片直接进入 `#/home?play=<剧集 ID>` 全屏播放，不再出现「查看详情 / 解析首集 / 复制 ID」工具按钮。
- **我的（`#/mine`）**：宿主 `vbox.auth.status()` 登录态、`openLogin` 登录窗口、资料 / 统计、收藏 / 点赞列表与取消操作、退出登录；页面顶部提供「去首页看短剧 / 历史与下载 / 解析工具」次级入口，旧历史与解析工具不再占据主导航。
- **历史与下载（`#/history`）**：本机解析历史（`hongguo.state.v1`）、云端观看记录（`read_progress/list` 失败回退 `read_history/list`，`multi-detail` 补全标题/封面，继续观看跳转 `#/home?play=<id>&vid=<vid>&start=<秒>` 从进度恢复）与 VBox 全局下载任务管理（暂停 / 继续 / 取消 / 重试）。
- **解析工具（`#/parse`）**：保留按视频 ID 解析、清晰度模式（`default` / `auto` / `software`）、内容类型（默认 `1004`）、结果卡片与复制地址 / 密钥 / 信息 / 全部结果，以及 CENC 下载；仍可作为 `#/parse?vid=<id>&auto=1` 被次级入口调用。
- **协议编排**：依次尝试 `videoTab`（官方 551 `player` 签名族：`x-argus` / `x-ladon` / `x-khronos` / `x-ss-req-ticket`）→ `mobileV5`（主 / 备 → `videoTab` 恢复）→ `legacy` → 注册单条 `registeredSingle` → `oldSingle`；所有 provider 共用同一份匿名设备身份（由 `getRecommendIdentity` 注册、缓存并持久化），不再重复注册或调用 `log.snssdk.com`。匿名设备注册遇到宿主旧匿名 Cookie 导致 0 ID 时带新 `iid` 重试一次（不清空用户登录 Cookie），匿名身份持久化到 `hongguo.identity.v1`（仅 `deviceID` / `installID` / `cdid` / `egdi`，不含 Cookie / 令牌 / 播放地址 / 密钥），总超时约 30 秒。
- **播放与解密**：优先使用 `player.embed` 将 libmpv 画面嵌入 iframe 元素，DOM 浮层叠加在其上；宿主不支持 `player.embed` 时回退 `player.play(source)` 覆盖层播放。CENC 清晰度把解析出的 `Key` 作为 `decryptKey` 传给宿主，由宿主解密后播放 / 下载；不支持 HLS/DRM 加密流。
- **降级**：缺失 `window.vbox` 时显示宿主说明页；缺少 `net` / `crypto` / `player` / `download` / `storage` / `auth` 能力时禁用对应操作并提示；复制失败、存储配额不足、宿主错误码均有提示。

## 页面

- `#/home`（默认）：沉浸式垂直视频流；无可用数据时显示加载 / 空态 / 错误重试；无 `window.vbox` 时显示说明页。
- `#/home?play=<剧集 ID>&vid=<可选分集>&start=<可选秒数>`：直接进入某部短剧的沉浸播放；`#/detail` 与 `#/play` 作为旧入口在路由层重定向到该播放流程。
- `#/search`：短剧搜索页，`?q=<关键词>` 自动搜索，结果点击直接播放。
- `#/history`：历史与下载页；`#/parse`：解析工具；`#/mine`：账号中心与工具箱入口。

## 权限与 `net` 白名单

权限按实际调用最小化声明：

| 权限 | 用途 |
| --- | --- |
| `net` | `vbox.net.request` 匿名设备注册 / 推荐 / 搜索 / 详情 / 评论 / 弹幕 / 账号接口；`vbox.player` / `vbox.download` 加载白名单内媒体地址也需要 |
| `media` | 封面 / 头像图片宿主代理（`vbox.media.image`）；CENC 媒体流由宿主在 `player.play` / `download.create` 内调度 |
| `player` | `vbox.player.play`（`player.embed` 内嵌播放或覆盖层回退） |
| `download` | `vbox.download.create/list/pause/resume/cancel/retry/onChange` |
| `filters` | `vbox.filters.list/apply/clear` 应用宿主已安装的 GLSL 着色器 / FFmpeg lavfi 滤镜包 |
| `storage` | `vbox.storage.get/set/remove` 保存历史与偏好（`hongguo.state.v1`）、匿名身份（`hongguo.identity.v1`）与观看节点（`hongguo.watch.v1`） |
| `auth` | 「我的」页的 `vbox.auth.openLogin/status/logout` 与宿主受控 Cookie 桥接 |

`net` 白名单（主机均来自协议常量与参考客户端端点，重定向在 `net.request` 内逐跳校验）：

- `api5-normal-sinfonlinea.fqnovel.com`、`api5-normal-sinfonlineb.fqnovel.com`、`api5-normal-hl.fqnovel.com`：`video_tab` / `multi_video_model` / `video_model` / `legacy` 播放解析接口、搜索 / 剧集详情接口（`/reading/bookapi/search/tab/v`、`/novel/player/multi_video_detail/v1`）与 App 账号 / 收藏 / 历史 / 评论 / 弹幕接口。
- `api5-normal-lf.fqnovel.com`：书城首页推荐备用主机。
- `reading.snssdk.com`：官方搜索（`/reading/bookapi/search/tab/v`、`suggest`、`cue`）未签名回退入口。
- `hongguoduanju.com`：登录窗口页面与官网账号资料接口（`/passport/account/info/v2/`）；登录 Cookie 由宿主容器保存，并通过清单 `auth.cookieBridge` 仅向 `api5-normal-sinfonlinea/b.fqnovel.com` 转发指定会话 Cookie 名。
- `log.snssdk.com`：旧版单条匿名注册接口，当前解析已复用 `log5-applog-lf.fqnovel.com` 的单一身份，不再调用该主机或桥接其匿名 Cookie，白名单中仅保留历史协议常量。
- `log5-applog-lf.fqnovel.com`、`log5-applog-lq.fqnovel.com`：官方匿名设备注册（`/service/2/device_register/`、`app_alert_check`）与旧单条注册常量。
- `vas-lf-x.snssdk.com`：`fallback_api` 备用视频接口。
- `*.qznovelvod.com`：最终媒体播放地址所在 CDN 主机（不同清晰度分布在不同 `v5-*.qznovelvod.com` 子域，使用子域通配；仅匹配子域，不匹配裸域）。
- `*.byteimg.com`、`*.fqnovelpic.com`、`*.douyinpic.com`、`*.pstatp.com`：封面 / 头像图床子域通配，仅用于 `media.image` / 图片代理，不匹配裸域。

`player.surface`、`player.tracks`、`media.prefetch`、`files.pick` 均已由宿主 SDK 1.1.0 实现，本插件当前按需使用 `player.embed` / `player.controls` / `danmaku` / `media.image` / `filters` / `crypto`；`vbox.filters` 仅在宿主实现且已安装滤镜包时提供可用项，缺失时显示空态。

## 开发与构建

要求 Node.js（已验证 v22）与 npm。插件源码位于 VBox 仓库 `examples/plugins/hongguo-vbox/`，不修改 VBox 宿主源码。

```powershell
npm install
npm test                    # 离线单测（协议 23 项 + 适配/历史 9 项 + API 契约 10 项 + 推荐 6 项 + 搜索/详情 7 项 + 账号 5 项 + 观看历史 4 项 + 评论/弹幕 5 项 + 观看节点/续播 4 项，共 73 项）
npm run build               # vue-tsc --noEmit && vite build → dist/
node tests/audit-dist.mjs   # 构建产物审计
npx tsx tests/live-probe.ts # 可选：真实上游接口探活（访问公网，勿频繁运行）
```

`npm test` 共 73 项离线测试，不访问网络；宿主侧 `media_crypto`、Cookie 桥接与 CENC 下载另由 Rust 单测覆盖。

- `vite.config.ts` 使用 `base: './'`、`sourcemap: false`、`modulePreload: false`（避免 Vite polyfill 注入全局 `fetch()`）。
- 产物为 `dist/index.html` + `dist/assets/index-*.js` + `dist/assets/index-*.css`，无 mock、无测试、无 source map；运行包打包 Vue 3 与 Element Plus 2.11（MIT，含其按需引入的运行时依赖）以及插件代码，协议加密原语全部来自宿主注入的 `vbox.crypto`。
- 离线测试通过 `tests/node-host-crypto.ts` 向 `src/protocol/host-crypto.ts` 注入与 `vbox.crypto` 同契约的 Node 实现；`@noble/*`、`fflate`、`buffer` 仅作为测试用 devDependencies，不进入 `dist/`。
- Vue 3 仅使用预编译 SFC（`<script setup lang="ts">`）；`src/main.ts` 引入 Element Plus 样式与 `immersive.css`，插件在 `:root` 用 VBox token 映射 `--el-*` 变量，图标使用自建内联 SVG（`src/components/AppIcon.vue`），不加载远程字体或 CDN；所有颜色 / 圆角 / 字号 / 间距来自 VBox 主题 token，全屏视频区域使用暗色渐变保证浮层可读。

## 打包与安装

```powershell
npm run package
```

产物为插件根目录下的 `hongguo-vbox-1.0.0.vboxpkg`，只包含根目录 `plugin.json` 与 `dist/`：

```text
hongguo-vbox-1.0.0.vboxpkg
├─ plugin.json
└─ dist/
   ├─ index.html
   └─ assets/
      ├─ index-*.js
      └─ index-*.css
```

安装：在 VBox 插件管理中选择本地 `.vboxpkg` 文件，确认权限（`net`、`media`、`player`、`download`、`filters`、`storage`、`auth`）、`net` 主机白名单与 `auth.cookieBridge` 范围后即可从侧栏「红果短剧」打开。开发模式修改后需重新构建并刷新 VBox 扩展页面。

## 已知限制与风险

- 需要宿主支持 `vbox.crypto` 同步加密原语能力；旧版 VBox 没有该能力时页面会提示并禁用解析 / 播放地址解析。
- 视频滤镜依赖宿主已实现 `vbox.filters` 能力与已安装的 GLSL / FFmpeg 滤镜包；宿主未提供或未安装时滤镜面板显示空态，不影响基础播放。
- 上下滑视频流依赖宿主 `player.embed` 在 iframe 元素内渲染 libmpv 画面；宿主仅支持 `player.overlay` 时会回退全屏覆盖层播放，页面浮层式互动/弹幕叠加体验受限。
- 上游接口、签名算法、设备注册流程与请求头可能随客户端更新而变化；接口也可能按视频、地区或风控策略返回业务错误或空数据。错误以错误码与阶段展示，可稍后重试或切换清晰度。
- 解析出的媒体地址通常有时效并由第三方 CDN 提供；不托管或代理视频内容，历史记录不保存播放地址与密钥。部分清晰度为 CENC 加密 MP4，播放 / 下载时把 `Key` 作为 `decryptKey` 传给宿主由宿主本地解密；HLS/DRM 等其它加密形态不支持；H.265 / `bytevc1` 能否播放取决于宿主解码能力。
- 最新协议修复已通过真实公网探针验证（HTTP/1.1 与 HTTP/2）：旧匿名 Cookie 注册重试、`video_tab` 返回 5 个清晰度（360P–1080P，CENC MP4）以及封面重写后返回 `image/jpeg`；沉浸式首页 / 分类封面墙 / 搜索直达播放 / 选集与控件展开 / 滤镜应用 / 点赞与评论抽屉 / 我的入口与 375px 移动布局通过无头 Edge + 模拟 `window.vbox` 冒烟验证。
- 真实 VBox 宿主内的安装、权限确认、真实 libmpv 画面渲染、滤镜包加载、宿主登录窗口、下载与云端进度端到端仍以实际 VBox 运行为准，需要在真实 VBox 中复验。
- 仅用于学习与个人合法用途，遵守目标站点服务条款与版权法律。

## 许可

GPL-3.0-only。上游来源与第三方库许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
