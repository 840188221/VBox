# 红果短剧（VBox 插件）

VBox 应用型插件，插件 id：`com.example.hongguo-vbox`。提供与 VBox 主题统一的短剧应用：首页推荐（推荐 / 真人剧 / 漫剧）、搜索、剧集详情与选集播放（页面内嵌 / 覆盖层、清晰度切换、连播、收藏点赞、分集评论与弹幕）、按视频 ID 解析多清晰度播放地址与解密密钥、宿主登录与账号中心、本机解析历史 / 云端观看记录（续播与进度同步）以及 VBox 全局下载队列管理。

协议算法与端点收集自公开上游客户端实现（见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)），以纯浏览器兼容 TypeScript 端口到插件中。全部网络请求通过 `window.vbox.net.request` 发出；哈希、AES-CBC、gzip、随机数、Buffer 与精确 JSON 解析等同步加密原语通过 VBox SDK 的 `window.vbox.crypto`（`vbox.supports('crypto')`）执行，插件运行包不再打包 `@noble/*`、`fflate`、`buffer` 等算法库。

## 功能

- **应用壳与路由（M1）**：hash 路由 `#/home`（默认首页推荐）、`#/search`（搜索）、`#/detail`（剧集详情）、`#/parse`（解析）、`#/history`（历史与下载）、`#/mine`（我的）；顶部品牌栏 + 桌面导航，窄屏（≤760px）切换为底部固定 5 项导航（≥44px 触控目标、safe-area 底部留白）；切换路由自动回到顶部，卸载时移除 `hashchange` 监听。
- **首页推荐（M1）**：推荐 / 真人剧 / 漫剧三个频道（`tab_type` 16 / 39 / 36），按官方 App 参数经 PureSign 签名（`X-Gorgon` / `X-Khronos` / `X-Ladon` / `X-Argus` / `X-Helios` / `X-Medusa` 等）请求书城 `tab/v` 与 `cell/change/v`；匿名设备身份经宿主 `vbox.storage`（键 `hongguo.identity.v1`）跨会话复用，若宿主 Cookie 容器残留旧匿名 Cookie 导致注册返回 0 ID，则带新 `iid` 重试一次注册（不清空用户登录 Cookie），签名不可用或业务码 110 时回退未签名请求。主机在 `api5-normal-sinfonlinea` → `api5-normal-hl` → `api5-normal-lf` 间轮换，每轮最多 12 页。卡片展示封面（经 `vbox.media.image` 代理并内存缓存；上游签名 `fqnovelpic.com` 的 `/novel-pic/` HEIC 封面会规范化为 `p3-novel.byteimg.com` 公开 JPEG，未知 HEIC 直接丢弃）、标题、集数标签、分类、简介与剧集 ID，支持「解析首集」跳转 `#/parse?vid=<首集>&auto=1` 自动解析、「复制 ID」、换一批、骨架屏 / 空态 / 错误重试、加载更多与 IntersectionObserver 触底加载（并做去重与卸载清理）。
- **搜索（M2）**：`#/search?q=<关键词>` 使用匿名身份发起已签名 App 搜索请求（`/reading/bookapi/search/tab/v`，携带分页游标 `offset` / `passback` / `search_id`，最多 12 页），签名不可用、被拒或返回空响应时回退到未签名 `reading.snssdk.com` 搜索；支持关键词校验（1–200 字）、骨架屏 / 空态 / 错误重试、触底与按钮加载更多、结果去重。结果卡片展示封面、标题、集数标签、分类 / 热度 / 版权 / 评分、简介、播放量与剧集 ID，支持「查看详情」、「解析首集」与「复制 ID」。
- **剧集详情与播放（M2）**：`#/detail?id=<剧集 ID>&vid=<可选首集>` 通过已签名 POST `/novel/player/multi_video_detail/v1` 获取剧集元数据（封面、状态、集数、播放 / 追剧数、分类、简介、演职人员与全部分集），失败时回退未签名请求；默认选中 `vid` 对应分集。分集网格支持选集与解析此视频（`#/parse?vid=<分集>&auto=1`）；播放时按默认模式解析该分集，优先选择 H.264 清晰度，支持清晰度切换、页面内嵌 / 覆盖层播放回退、暂停 / 继续、静音、停止、错误重试与「连播」开关（本集结束后自动解析并播放下一集）；离开页面或停止时释放句柄与监听。
- **账号、我的与点赞收藏（M3）**：`#/mine` 通过 `vbox.auth.status()` 读取宿主隔离 Cookie 容器是否已登录；未登录时点击「登录红果短剧」调用 `vbox.auth.openLogin({ url: 'https://hongguoduanju.com/', readyCookie: 'sessionid', timeoutSecs: 180 })` 打开宿主管理的登录窗口，登录后并行加载账号资料（App 接口失败回退官网资料接口）、账号统计（关注 / 粉丝 / 获赞 / 签名）、我的收藏（轻量条目在可用时经 `multi-detail` 补全）与最近点赞（分页加载更多）；支持取消收藏（确认后提交）、取消点赞与退出登录（`vbox.auth.logout()` 清空容器）。详情页登录后提供收藏 / 点赞切换并可读取当前状态；所有账号接口均为已签名 App 请求，Cookie 仅由宿主容器按清单 `auth.cookieBridge` 自动注入，插件 JS 不接触 Cookie 与令牌。
- **历史与下载（M4）**：`#/history` 分为「解析历史 / 云端观看 / 下载任务」三个标签页。解析历史读取 `hongguo.state.v1` 非敏感元数据，支持重新解析、删除与确认清空；云端观看在宿主登录态下请求已签名 `read_progress/list`（失败时回退 `read_history/list`）并按需用 `multi-detail` 补全标题 / 封面，展示观看进度条、集数与时间，支持「继续观看」（跳转详情并携带 `vid` 与 `start` 秒数恢复起播）与查看详情；下载任务通过 `vbox.download.list/onChange` 展示全局队列进度、速度与大小，支持暂停 / 继续 / 取消 / 重试。详情页播放时若已登录，会在暂停、停止、播完或切集时异步上报观看进度到 `read_progress/upload`（失败不影响播放）。
- **评论与弹幕（M5）**：详情页按当前选中分集加载评论（已签名 POST `comment/list`，游标分页、加载更多与刷新）；登录后支持发表评论（1–500 字，发布成功即时插入列表）、评论点赞 / 取消点赞（按 `action_type` 8/9 与 `Comment-Source` 头），列表仅展示当前分集且状态可见的评论。播放时按弹幕窗口拉取 `comment_type=20` 的弹幕（30 秒窗口、`next_query_danmaku_list_time` 续拉与去重），在页面内嵌播放画面上叠加滚动弹幕层（按播放进度定位，不拦截点击）；登录后可在播放面板发送弹幕（1–50 字，取当前播放位置并处理 429 冷却提示），覆盖层播放时仍可发送但不叠加页面弹幕层。
- **解析**：输入视频 ID（1–32 位纯数字），可选清晰度模式（`default` 默认 / `auto` 自动 / `software` 软解仅 H.264）与内容类型（默认 `1004`）。
- **协议编排**：依次尝试 `videoTab`（官方 551 `player` 签名族：`x-argus` / `x-ladon` / `x-khronos` / `x-ss-req-ticket`）→ `mobileV5`（主 / 备 → `videoTab` 恢复）→ `legacy` → 注册单条 `registeredSingle` → `oldSingle`；所有 provider 共用同一份匿名设备身份（由 `getRecommendIdentity` 注册、缓存并持久化，详情页 / 解析页通过 `createResolver` 的 `identity` 注入），不再重复注册或调用 `log.snssdk.com`，总超时约 30 秒。
- **结果卡片**：展示清晰度、编码、分辨率、时长、播放地址与加密行的 `Key`；支持复制地址 / 密钥 / 单条信息 / 全部结果。
- **播放**：先通过 `vbox.supports('player.embed')` 选择页面内嵌元素播放，不支持时回退到 `vbox.player.play(source)` 全屏覆盖层；加密清晰度会把 `Key` 作为播放源的 `decryptKey` 字段传给宿主，VBox 宿主对 CENC（AES-128-CTR）加密 MP4 解密到缓存后播放。同一时间仅一路播放，切换 / 停止 / 离开页面时释放句柄与监听。
- **下载**：通过 `vbox.download.create` 加入 VBox 全局下载队列，按 URL 去重，展示进度并支持暂停 / 继续 / 取消 / 重试；加密清晰度同时传 `decryptKey`，宿主在下载完成后解密为普通 MP4 再登记完成。
- **历史**：通过 `vbox.storage`（键 `hongguo.state.v1`）保存最近 30 条解析元数据（视频 ID、模式、内容类型、时间、清晰度数量与摘要），**不保存**播放地址、密钥、设备标识或 Cookie；支持重新解析、删除与确认清空。
- **匿名身份缓存**：通过 `vbox.storage`（键 `hongguo.identity.v1`）仅保存匿名设备注册返回的 `deviceID` / `installID` / `cdid` / `egdi` 以便跨会话复用并避免重复注册；不保存任何 Cookie、登录令牌、播放地址或解密密钥。
- **接口契约层（M0）**：`src/api/` 固化首页推荐 / 续刷、搜索、剧集详情、账号资料、历史、收藏 / 点赞、评论 / 弹幕与写操作的端点与归一化模型，并由 `tests/fixtures/api/` + `tests/api-contract.test.ts` 离线覆盖；M1 首页推荐（`src/services/recommend.ts` / `src/protocol/recommend-sign.ts`）、M2 搜索 / 详情（`src/services/search.ts` / `src/services/detail.ts`）、M3 账号 / 收藏 / 点赞（`src/services/account.ts` / `src/services/app-request.ts`）、M4 云端观看历史 / 进度（`src/services/history-sync.ts`）与 M5 评论 / 弹幕（`src/services/comments.ts` / `src/services/danmaku.ts`）复用该契约层。
- **降级**：缺失 `window.vbox` 时给出说明页；缺失 `net` / `crypto` / `player` / `download` / `storage` 能力或权限时禁用对应操作并提示（缺少 `vbox.crypto` 时无法解析签名请求）；复制失败、存储配额不足、宿主错误码均有提示。

## 页面

- `#/home`（默认）：首页推荐流（频道切换、卡片、换一批、加载更多）；无可用推荐数据时展示骨架屏 / 空态 / 错误重试；无 `window.vbox` 时显示宿主说明页。
- `#/search`：短剧搜索页；`?q=<关键词>` 自动搜索，支持结果分页、查看详情、解析首集与复制 ID（M2）。
- `#/detail`：剧集详情页；`?id=<剧集 ID>&vid=<可选视频 ID>&start=<可选起播秒数>` 展示简介 / 演职人员 / 分集，支持选集、播放、清晰度切换、连播、收藏 / 点赞（登录后）、续播起播、评论文本 / 点赞 / 加载更多（登录后）、发送弹幕与内嵌播放弹幕层，以及跳转解析（M2–M5）。
- `#/parse`：解析表单、解析结果、播放控制、下载任务与说明；支持 `?vid=<id>&auto=1` 由首页「解析首集」或详情页「解析此视频」自动填入并解析。
- `#/history`：历史与下载页（M4）：本机解析历史、登录后的云端观看记录（进度条 / 继续观看）与 VBox 下载任务控制。
- `#/mine`：账号中心（M3）：未登录时为宿主登录入口；登录后展示账号资料 / 统计、我的收藏与最近点赞，支持分页、取消收藏 / 点赞与退出登录。

## 权限与 `net` 白名单

权限按实际调用最小化声明：

| 权限 | 用途 |
| --- | --- |
| `net` | `vbox.net.request` 发起匿名设备身份 / 视频模型 / 契约层业务请求；`vbox.player` / `vbox.download` 加载白名单内媒体地址也需要 |
| `media` | 封面 / 头像图片宿主代理（`vbox.media.image`）与后续 CENC 媒体流宿主代理（`vbox.media.stream`） |
| `player` | `vbox.player.play`（覆盖层或 `element` 内嵌播放） |
| `download` | `vbox.download.create/list/pause/resume/cancel/retry/onChange` |
| `storage` | `vbox.storage.get/set/remove` 保存历史与偏好、匿名设备身份缓存 |
| `auth` | 「我的」页的 `vbox.auth.openLogin/status/logout` 与宿主受控 Cookie 桥接 |

`net` 白名单（主机均来自协议常量与参考客户端端点，重定向每一跳同样受白名单约束）：

- `api5-normal-sinfonlinea.fqnovel.com`、`api5-normal-sinfonlineb.fqnovel.com`、`api5-normal-hl.fqnovel.com`：`multi_video_model` / `video_model` / `legacy` 播放解析接口、已签名搜索 / 剧集详情接口（`/reading/bookapi/search/tab/v`、`/novel/player/multi_video_detail/v1`）与 App 账号 / 收藏 / 历史 / 评论 / 弹幕接口。
- `api5-normal-lf.fqnovel.com`：书城首页推荐备用主机。
- `reading.snssdk.com`：官方搜索（`/reading/bookapi/search/tab/v`、`suggest`、`cue`）未签名回退入口。
- `hongguoduanju.com`：登录窗口页面与官网账号资料接口（`/passport/account/info/v2/`）；登录 Cookie 由宿主容器保存，并通过清单 `auth.cookieBridge` 仅向 `api5-normal-sinfonlinea/b.fqnovel.com` 转发指定会话 Cookie 名。
- `log.snssdk.com`：旧版单条匿名注册接口（`/service/2/device_register/`），当前解析已改为复用 `log5-applog-lf.fqnovel.com` 的单一匿名身份，不再调用该主机，清单中仅保留历史协议白名单；其匿名 Cookie 也不再经 `auth.cookieBridge` 转发，避免旧 Cookie 污染新身份。
- `log5-applog-lf.fqnovel.com`、`log5-applog-lq.fqnovel.com`：官方匿名设备注册（`/service/2/device_register/`、`app_alert_check`）与旧单条注册常量。
- `vas-lf-x.snssdk.com`：`fallback_api` 备用视频接口。
- `*.qznovelvod.com`：最终媒体播放地址所在 CDN 主机（不同清晰度分布在不同 `v5-*.qznovelvod.com` 子域，无法逐个穷举，故使用子域通配；仅匹配子域，不匹配裸域）。
- `*.byteimg.com`、`*.fqnovelpic.com`、`*.douyinpic.com`、`*.pstatp.com`：封面 / 头像图床子域通配（参考客户端把这几类域视为图片 CDN，实际子域随 CDN 调度变化；仅用于 `media.image` / 图片代理，不匹配裸域）。

`filters`、`player.surface` 为规划能力，本插件不使用。`vbox.media.image` 已在首页 / 搜索 / 详情 / 我的封面与头像使用；`auth.login` 已在「我的」页的登录 / 状态 / 退出使用，登录 Cookie 由宿主隔离容器按 `auth.cookieBridge` 自动注入；`media.stream` 由 `vbox.player.play` / `vbox.download.create` 在宿主内部按 CENC `decryptKey` 调度解密与播放，插件不直接调用；`vbox.crypto` 为无权限 SDK 能力；`player.play` 与 `download.create` 的 `decryptKey` 支持 CENC（AES-128-CTR）加密 MP4，HLS/DRM 加密流不支持。

## 开发与构建

要求 Node.js（已验证 v22）与 npm。插件源码位于 VBox 仓库 `examples/plugins/hongguo-vbox/`，不修改 VBox 宿主源码。

```powershell
npm install
npm test                    # 离线单测（协议 23 项 + 适配/历史 9 项 + API 契约 10 项 + 推荐 6 项 + 搜索/详情 7 项 + 账号 5 项 + 观看历史 4 项 + 评论/弹幕 5 项，共 69 项）
npm run build               # vue-tsc --noEmit && vite build → dist/
node tests/audit-dist.mjs   # 构建产物审计
npx tsx tests/live-probe.ts # 可选：真实上游接口探活（访问公网，勿频繁运行）
```

`npm test` 覆盖协议 23 项、适配/历史 9 项、API 契约 10 项、推荐签名 / 服务 6 项、搜索 / 详情服务 7 项、账号 / 收藏 / 点赞服务 5 项、观看历史 / 进度服务 4 项与评论 / 弹幕服务 5 项（共 69 项，离线，不访问网络）；宿主侧 `media_crypto`、Cookie 桥接与 CENC 下载另由 Rust 单测覆盖。

- `vite.config.ts` 使用 `base: './'`、`sourcemap: false`、`modulePreload: false`（避免 Vite polyfill 注入全局 `fetch()`）。
- 产物为 `dist/index.html` + `dist/assets/index-*.js` + `dist/assets/index-*.css`，无 mock、无测试、无 source map；运行包打包 Vue 3 与 Element Plus 2.11（MIT，含其按需引入的运行时依赖）以及插件代码，协议加密原语全部来自宿主注入的 `vbox.crypto`。
- 离线测试通过 `tests/node-host-crypto.ts` 向 `src/protocol/host-crypto.ts` 注入与 `vbox.crypto` 同契约的 Node 实现；`@noble/*`、`fflate`、`buffer` 仅作为测试用 devDependencies，不进入 `dist/`。
- Vue 3 仅使用预编译 SFC（`<script setup lang="ts">`）；`src/main.ts` 引入 Element Plus 样式，插件在 `:root` 用 VBox token 映射 `--el-*` 变量（宿主注入的同名 token 优先），图标使用自建内联 SVG（`src/components/AppIcon.vue`），不加载远程字体或 CDN；所有颜色 / 圆角 / 字号 / 间距来自 VBox 主题 token，`html, body` 透明。

## 打包与安装

`.vboxpkg` 是 ZIP 文件，根目录必须直接包含 `plugin.json` 与 `dist/`（不包含外层文件夹、测试、`node_modules` 或源码）。仓库提供基于 `fflate` 的打包脚本（同时输出 SHA-256）：

```powershell
npm run package
```

产物为插件根目录下的 `hongguo-vbox-1.0.0.vboxpkg`，结构如下：

```text
hongguo-vbox-1.0.0.vboxpkg
├─ plugin.json
└─ dist/
   ├─ index.html
   └─ assets/
      ├─ index-*.js
      └─ index-*.css
```

安装：在 VBox 插件管理中选择本地 `.vboxpkg` 文件，确认权限（`net`、`media`、`player`、`download`、`storage`、`auth`）、`net` 主机白名单与 `auth.cookieBridge` 范围后即可从侧栏「红果短剧」打开。

## 已知限制与风险

- 需要宿主支持 `vbox.crypto` 同步加密原语能力；旧版 VBox 没有该能力时页面会提示升级并禁用解析。
- 上游接口、签名算法、设备注册流程与请求头可能随客户端更新而变化；接口也可能按视频、地区或风控策略返回业务错误或空数据。错误会以错误码与阶段展示，可稍后重试或切换清晰度模式。
- 解析出的媒体地址通常有时效，且由第三方 CDN 提供；插件不托管或代理视频内容，历史记录也不保存地址与密钥。
- 部分清晰度为 CENC 加密 MP4（带 `Key`）。播放 / 下载时插件把 `Key` 作为 `decryptKey` 传给宿主，由宿主在本地校验并解密后播放或保存为普通 MP4；界面仍保留密钥展示与复制。HLS/DRM 等其它加密形态不在支持范围内；解密失败时请切换清晰度。H.265 / `bytevc1` 行能否播放同样取决于宿主解码能力，可选择「软解兼容（H.264）」仅保留 H.264。
- 视频 ID 无效、已下架、受版权 / 地区限制或触发站点风控时会解析失败；本插件不规避这些限制。
- 最新修复已通过真实公网探针验证（HTTP/1.1 与 HTTP/2）：带真实过期匿名 Cookie 的注册自动重试成功、`video_tab` 返回 5 个清晰度（360P–1080P，CENC 加密 MP4）、真实封面经规范化后可返回 `image/jpeg`；真实 VBox 宿主内的安装、权限确认、原生播放器解码与下载/登录窗口仍需在真实 VBox 中复验。
- M1–M5 开发期间上游推荐、搜索、详情、账号、观看记录、评论与弹幕接口曾返回空响应或受限（HTTP 200、空 body / 429 风控）；这些接口的真实上游联调、宿主登录窗口与加密媒体端到端未全部覆盖，部分页面由离线 fixture / 模拟 HTTP 测试，以及使用真实 VBox 主题 token 与模拟宿主 API（含 mock 登录窗口、Cookie 状态、下载队列与播放进度事件）的无头 UI 冒烟覆盖，实际宿主安装运行与登录流程仍需在真实 VBox 中复验。
- 页面弹幕层仅在 `player.embed` 页面内嵌播放模式可见；覆盖层播放时原生画面在宿主层绘制，插件页面无法叠加弹幕（仍可正常发送并记录到接口）。发表评论 / 发送弹幕 / 点赞需先登录，且上游可能返回冷却或风控错误。
- 仅用于学习与个人合法用途，遵守目标站点服务条款与版权法律。

## 许可

GPL-3.0-only。上游来源与第三方库许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
