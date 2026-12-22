# VBox 插件 AI 开发规范

本规范面向使用 AI 助手（或自己带着 AI 写代码）开发 VBox 应用型插件的场景。它规定 AI 必须遵守的边界、必须产出的文件，以及交付前的验收标准。

**规范的效力顺序**：`spec.md`（行为契约）＞ `vbox-api.d.ts`（类型）＞ `manual.md`（实操）＞ 本文。任何文档与类型冲突时，以 `spec.md` 为准，并在插件仓库的 issue 里报告文档差异；不要自行猜测新接口。

> 状态（SDK 1.3.0）：插件管理、运行时、内嵌元素播放（`player.embed`）、独立表面（`player.surface`）、字幕/音轨轨道（`player.tracks`）、宿主播放器控制条（`player.controls`）、弹幕叠加层（`danmaku`）、图片批量预取与缓存（`media.prefetch`）、统一本地文件选择与本地字幕选择（`files.pick` + `player.tracks`）、同步加密原语（`crypto`）、受控视频预览流（`media.stream`）、登录（`auth.login`）、会话滤镜（`filters`）、SDK UI Kit 公共样式 / `vbox.ui.posterCard()`（`ui.kit`）与开发者模式均已实现。调用任何能力前仍应先用 `vbox.supports()` 检测，并为不支持的情况准备降级。开发者模式可在「设置 → 插件 → 开发者模式」中登记本地目录（重启后保留），填写 Vite dev server 地址后可直接带 HMR 调试、无需反复 build；清单变更会自动刷新重载。完整示例见 `VBox-plugins` 仓库的 `plugins/vbox-hello/`。

## 1. 给 AI 的固定输入

开始任务前，AI 应确认自己读到了以下材料。可以只把与本任务相关的部分贴进上下文，但 `vbox-api.d.ts` 必须完整提供：

- `spec.md`：插件包、清单、权限、API 语义、CSP 与限制。
- `vbox-api.d.ts`：唯一的类型来源；把声明文件复制进插件项目（例如 `src/vbox-api.d.ts`），不要手写一个近似版本。
- `manual.md`：Vite 配置、主题用法、播放器/下载/滤镜/存储示例。
- 本规范：AI 的硬性规则与验收清单。

在插件仓库里放一个 `AGENTS.md`，把这些材料的位置和硬性规则告诉后续的 AI 会话（可直接使用本文第 9 节的模板）。

开始前 AI 必须明确：插件要做什么、面向哪个站点/接口、是否需要登录、是否要求信息流内嵌 mpv、目标 VBox 最低版本。缺少这些信息时，先问 1～3 个关键问题；不要用假设悄悄补齐。

## 2. 硬性规则

### 2.1 运行时边界

- 插件是浏览器环境中的 HTML/JS 应用，运行在 `sandbox="allow-scripts"` 的 iframe 内，源是不透明源。**没有** `require`、`import('fs')`、`process`、`Buffer`、Node API、Tauri API、`invoke()`、`__TAURI__`。
- 禁止使用 `eval`、`new Function`、`WebAssembly`、`Worker`、`SharedWorker`、`importScripts`。Vue 必须使用预编译 SFC 和运行时构建；不要引入带模板编译器的构建或 `vue/dist/vue.esm-bundler.js` 这种需要动态编译的入口。
- 禁止直接发起网络访问：不使用 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`navigator.sendBeacon`，不创建 `<script src="http...">`、`<link href="http...">`、远程 `<img>`、`@import` 远程 CSS 或远程字体。远程内容只能通过 `vbox.net` 或 `vbox.media.image` 获取。
- 禁止使用 `localStorage`、`sessionStorage`、`IndexedDB`、`document.cookie`、Cache API。持久化只用 `vbox.storage`；登录态只由宿主管理。
- 禁止内联脚本（`<script>` 内含代码、`on*="..."`、`javascript:` URL）。样式优先写进随包的 CSS 文件；不要依赖 `unsafe-eval`。
- 禁止 `<iframe>`、`<embed>`、`<object>`、`<portal>`；不要在 iframe 里嵌入登录页或其他网站页面。
- 不使用 history 路由（`history.pushState` / `createWebHistory`）；使用 hash 路由，并把 `base: './'` 写进 Vite 配置。
- 插件功能必须自包含在插件包里：不修改 VBox 源码、不依赖 VBox 的 Vue 组件、不读写 VBox 的配置文件、不引用 `--el-*` 变量或 VBox 内部 CSS 类名。
- 插件页面的 `html`、`body`、`#app` 或全屏根容器不得设置不透明背景色，以免盖住 VBox 的 `.app-content` 背景与亚克力效果；页面根背景保持透明，只在卡片、面板等内容容器上使用 `--surface-*` token 设置背景。

### 2.2 能力调用边界

- 远程请求 → `vbox.net.request/json/text`。请求的主机必须在清单 `net` 白名单里。
- 图片 → `vbox.media.image`。远程 `<img src>` 被 CSP 禁止。
- 原生播放（VBox 的 mpv、覆盖层控件、滤镜、字幕）→ `vbox.player.play`；要把原生 mpv 画面嵌进插件页面的元素，传 `options.element`（`player.embed`，调用前检查 `vbox.supports('player.embed')`）。需要 `fit: 'cover'`、`setSource()`、`autoPause` 时用 `vbox.player.mount(element, source, options)`（`player.surface`，先 `supports('player.surface')`）。内嵌播放时可挂载 `vbox.player.controls` 声明并复用 VBox 原版播放器控制条（`buttons` 选择按钮，`qualities` 提供分辨率选择，`episodes` 提供选集）。
- 字幕 / 音轨 → `vbox.player.tracks.get / setAudio / setSubtitle / pickSubtitle / addSubtitle / onChange`（需 `player` 权限）；统一选文件用 `vbox.files.pick / pickMultiple`（需 `files` 权限）；`addSubtitle` 仅接受本会话由宿主文件选择器选过的路径。
- 图片预取与缓存 → `vbox.media.prefetch(sources, { cache, ttlSec, concurrency, load })`（能力键 `media.prefetch`，需 `media` 权限）；`vbox.media.image(source, { cache, ttlSec })`（`cache`: `auto` / `refresh` / `no-store`）。
- 竖屏视频流的上下滑动切换用 `scroll-snap-type: y mandatory` + `IntersectionObserver`；当前卡片挂载一个透明的 `.video-screen` 元素，通过 `vbox.player.play(source, { element, muted: true })` 让宿主 libmpv 画在该元素位置，切换前 `stop()` 旧句柄；不要用 iframe 内 `<video>` 播放信息流来冒充 mpv。视频素材随包提供，远程视频流等 `vbox.media.stream` 可用后再接入。
- 下载 → `vbox.download.create`，任务进入 VBox 全局下载队列。不要自己下载文件再保存（插件也没有文件系统权限）。
- 滤镜 → `vbox.filters.list` / `apply` / `clear`，参数是已安装滤镜包的 id。不要内联 GLSL 或 lavfi 字符串；不要引导用户绕过 VBox 的滤镜设置；不要自动安装滤镜包。
- 持久化 → `vbox.storage`，值必须 JSON 可序列化；单插件配额 5 MB。
- 主题 → CSS 变量（`--bg`、`--surface-card`、`--text`、`--border-light`、`--accent`、`--text-on-accent`、`--space-*`、`--radius-*`、`--shadow-*`、`--fs-*` 等）加 `vbox.theme.onChange`；不要写死颜色。
- 统一卡片 UI → 优先使用 SDK UI Kit 公开类名（`.vbox-card`、`.vbox-poster-grid`、`.vbox-poster-card` 等）或 `vbox.ui.posterCard(options)`，不要重复实现 VBox 的封面卡片样式；检测 `vbox.supports('ui.kit')`。
- 系统交互 → `vbox.ui.toast / confirm / copyText / openUrl`。不要用 `window.open`、`alert`、`confirm`、`prompt` 代替。
- 登录 → `vbox.auth.openLogin`（必须 `vbox.supports('auth.login')`）；登录成功后在宿主里验证，插件永远拿不到 Cookie。
- 能力是否可用用 `vbox.supports(name)` 判断。规划能力不可用时，给出明确的降级提示（例如「当前 VBox 版本不支持内嵌播放，已改用覆盖层播放」或「请升级 VBox」）。**禁止**用 `<video>` 直接拉远程视频来假装 mpv 播放，也禁止用 iframe 内嵌网页代替所需功能。

### 2.3 安全与合规红线

- 不读取、推断或导出 VBox 的 Cookie、令牌、用户数据；不在日志、存储或网络请求里放敏感信息。
- 不实现绕过 DRM、付费墙、访问控制、验证码、风控或站点反爬的能力。登录只能由用户在宿主登录窗口中完成。
- 不伪装请求来源、不伪造 `Cookie` / `Host` / `Origin` / `Referer` 头来突破白名单或权限；请求头只设置业务需要的值。
- 不进行后台静默播放、自动批量下载、刷量、爬取用户通讯录等行为；所有下载与播放都要有明确的用户操作或可见的任务状态。
- 权限最小化：只申请用到的权限，`net` 主机按域名逐一列出，优先用精确主机名而不是 `*.example.com`。不要申请 `storage` 以外的「备用」权限。
- 第三方站点的使用条款与版权由插件作者和用户承担；AI 应在交付说明里提示这一点。

### 2.4 代码与交付

- 使用 TypeScript（`strict: true`）。复制 `vbox-api.d.ts` 作为全局声明，不要用 `any` 绕过类型来虚构 API；确实需要处理宿主数据时在边界处做校验。
- Vue 3 使用 `<script setup lang="ts">` 的 SFC；样式放 `<style scoped>` 或独立 CSS 文件。也可以不用框架。
- 每个事件监听、定时器、观察者、媒体流、播放句柄、表面句柄都必须在页面卸载时清理。
- 不把 `node_modules`、测试数据、开发 mock、源码映射、`plugin.json` 之外的配置文件打进发布包。
- 构建产物必须通过 `vite build`；`index.html` 的资源引用必须是 `./` 相对路径。
- 交付时给出：安装方式、权限与白名单的用途说明、已知限制（尤其是规划能力）、验证记录（构建/手动测试）、版本号。

## 3. 推荐的项目结构

```
vbox-<name>/
├─ AGENTS.md                   给 AI 的仓库规则（见第 9 节）
├─ plugin.json
├─ package.json
├─ vite.config.ts
├─ index.html
├─ src/
│  ├─ main.ts
│  ├─ App.vue
│  ├─ api/
│  │  ├─ client.ts             封装 vbox.net、错误映射、分页
│  │  └─ site.ts               站点接口与类型
│  ├─ components/
│  ├─ composables/             播放、主题、清理等可复用逻辑
│  ├─ vbox-api.d.ts
│  └─ styles/tokens.css        只用 var(--...) 的扩展样式
└─ tests/                      可选：纯函数与渲染测试
```

- 站点接口类型集中在 `api/site.ts`，页面组件不直接拼 URL。
- 需要在浏览器预览时，mock 放在 `src/dev-mock.ts`，只在 `import.meta.env.DEV` 下动态引入，确保构建产物不包含它（或在 `vite.config.ts` 里用条件入口）。
- 状态管理保持轻量：简单页面用组合式 API 或小 store 即可；不要为插件引入与 VBox 版本耦合的大型依赖。

## 4. AI 工作流

AI 应按下面的顺序工作，每一步产出可见结果，再进入下一步。

### 4.1 需求与能力对照

先把用户需求逐条映射成能力表。示例（抖音信息流）：

| 需求 | 能力 | 状态 | 降级/备注 |
| --- | --- | --- | --- |
| 推荐流接口 | `vbox.net.json` | 首期 | 域名必须进 `net` 白名单 |
| 封面/头像 | `vbox.media.image` / `vbox.media.prefetch` | 首期 | 不持久化代理地址；预取可配缓存策略 |
| 登录 | `vbox.auth.openLogin` | 已实现 | 不支持时提示升级，不伪造登录 |
| 信息流内嵌 mpv | `vbox.player.play` + `options.element`（`player.embed`）或 `vbox.player.mount`（`player.surface`） | 首期 | 不支持 `player.surface` 时降级为 `player.embed` / 覆盖层 `player.play` |
| 字幕 / 音轨 / 本地字幕 | `vbox.player.tracks` + `vbox.files.pick` | 已实现 | 能力/权限缺失时隐藏对应 UI；`addSubtitle` 仅用本会话选过的路径 |
| 下载 | `vbox.download.create` | 首期 | 进入 VBox 下载队列 |
| 滤镜 | `vbox.filters.apply` | 已实现 | 只引用已安装的包 id；不可用时提示 |

如果某个核心需求只能通过被禁止的方式实现，AI 必须停下来说明冲突，而不是绕开规则。

### 4.2 清单先行

先写 `plugin.json`：id、name、version、sdk、entry、perms、net 白名单、nav。再写页面。写完后回读一次，确认每个权限都有对应的调用点，每个调用点都有对应权限。

### 4.3 界面与 mock

先在没有宿主 API 的情况下把页面、路由、主题、加载/空/错误状态做出来。使用主题变量，不在组件里写死颜色；不依赖 VBox 内部类名。此时可以引入 `dev-mock.ts`，但要在交付前确认它不在发布包里。

### 4.4 接入真实能力

逐个替换 mock，按「网络 → 图片 → 播放 → 下载 → 存储」推进。每个能力都处理三类失败：权限/白名单错误、网络/HTTP 错误、业务空数据。不要只写 happy path。

### 4.5 构建与验收

- 运行 `npm run build`（或 `tsc --noEmit && vite build`）：类型错误、CSP 风险（按第 5 节人工检查）、绝对路径资源都算未完成。
- 如果不了解宿主，不要声称「已测试通过」：写清楚哪些验证做了、哪些只能在 VBox 宿主里验证。
- 交付前逐项过第 5 节的检查表。

## 5. 交付前检查表

**清单与权限**

- [ ] `id` 为反域名且未改过；`version` 递增；`sdk` 为宿主版本范围。
- [ ] `permissions` 与实际调用一致，无多余权限；`net` 只列必要主机，尽量精确。
- [ ] `entry` 指向构建产物；`icon` 存在且不超过 1 MB；`contributes.nav` 的 `page` 与路由一致。
- [ ] `manifestVersion: 1`；JSON 无注释、无尾随逗号。

**安全/CSP**

- [ ] 没有内联脚本、`on*`、`javascript:`、`eval`、`new Function`、`WebAssembly`、Worker。
- [ ] 没有直接 `fetch`/XHR/WebSocket、`localStorage`/`IndexedDB`/`document.cookie`、远程 `img`/CSS/字体。
- [ ] 没有 `<iframe>`/`<embed>` 登录页；`openUrl` 只打开经用户确认的外部链接。
- [ ] 没有 Cookie/令牌/密码写入存储或日志；没有绕过登录/风控/DRM 的逻辑。
- [ ] 通过 `vbox.supports()` 检测规划能力；不支持时有清晰提示或降级。

**功能**

- [ ] 首页、详情、搜索/分类（如适用）具备加载、空、错误状态；分页不重复、不丢失。
- [ ] 登录状态与失效（401）有处理；退出登录/失效后界面回到未登录态。
- [ ] 播放：覆盖层或表面至少一种可用；播放错误有提示；离开页面会停止播放并释放表面/句柄。
- [ ] 下载：任务进入队列、刷新后能恢复列表；重复点击不会造成明显重复任务；暂停/继续/取消/重试有反馈。
- [ ] 滤镜：只引用已安装包；缺包时提示去设置安装；页面卸载后不会继续假设滤镜已附加。
- [ ] 持久化：键名合法、体积受控、结构有版本字段（便于以后迁移）。
- [ ] 主题：浅色/深色都检查；所有颜色来自 token；不出现透明背景上的白字等对比度问题。
- [ ] 键盘可达（Tab/Enter/Esc）；按钮有可读文本或 `aria-label`；图片有 `alt`。

**生命周期与性能**

- [ ] 卸载时清理：事件监听、`setInterval`/`setTimeout`、IntersectionObserver、`handle.on` 取消、`media.stream.release()`、`surface.destroy()`、`player.stop()`。
- [ ] 长列表有分页或虚拟滚动；图片懒加载；没有每秒大量 DOM 更新。
- [ ] 窗口缩放、侧栏折叠、页面切换后布局正常；无横向滚动条。

**构建与打包**

- [ ] `base: './'`；`dist/index.html` 中没有 `src="/..."`、`href="/..."`。
- [ ] `dist/` 不含 mock、`node_modules`、源映射（如不需要）、测试文件、密钥。
- [ ] 发布包在根目录同时有 `plugin.json` 与 `dist/`；`sha256` 已计算。
- [ ] 在 VBox（或宿主可用时）走通一次「本地导入 → 权限确认 → 侧栏打开 → 播放/下载/存储」；在说明里写明验证范围与宿主版本。

## 6. 常见陷阱（AI 尤其容易犯）

| 现象 | 原因 | 正确做法 |
| --- | --- | --- |
| 打包后白屏，控制台 404 | Vite 没设 `base: './'` | `base: './'`，检查产物路径 |
| 控制台报 CSP 错误 | 内联脚本、远程 CDN、直接 `<img>` | 删除内联脚本/远程资源，改用 `vbox.net`、`vbox.media.image` |
| Vue 报错需要运行时编译器 | 用了带 compiler 的 Vue 构建或运行时字符串模板 | 只用 SFC 预编译；不要 `template:` 字符串 |
| 刷新后页面 404 | 用了 history 路由 | 用 `createWebHashHistory` 或手动 `hashchange` |
| 网络请求被拒 | 域名没进白名单或用了通配不匹配裸域 | 精确列出主机；重定向目标也要加 |
| 图片裂开 | 直接设置远程 URL 或持久化了代理 URL | 渲染时调用 `vbox.media.image()`，不持久化 |
| 表面挂载失败 `E_BUSY` | 重复 `mount()` | 复用单表面，或先 `destroy()` |
| 滑动后视频继续播放 | 没有处理 `autoPause` 后的恢复/切换 | 监听可见性，切换源或调用 `play()`；离开时释放 |
| `localStorage` 不工作 | 沙箱是不透明源 | 改用 `vbox.storage` |
| 存储报配额错误 | 累积历史/缓存过大 | 截断列表、压缩结构、旧数据迁移 |
| 缺滤镜时播放报错 | 用户未安装对应滤镜包 | 先 `list()` 检查并提示，不要自动安装 |
| 发布包带进 mock/测试文件 | 直接压缩了整个项目目录 | 只压 `plugin.json` 和 `dist/`，打包前清理 |

## 7. AI 交付说明的格式

AI 完成任务时，用下面的结构汇报，避免只说「已完成」：

1. **做了什么**：页面/能力清单，关键文件。
2. **权限与白名单**：每个权限为什么需要；新增了哪些主机。
3. **能力状态**：哪些是首期可用，哪些依赖规划能力，降级方案是什么。
4. **验证情况**：执行过的命令与结果（如 `npm run build` 通过）、在 VBox 里实际验证过的范围；没验证的要明说。
5. **已知限制与风险**：站点接口变化、登录/风控、版权/条款、宿主最低版本。
6. **下一步**：可选项（例如接入 `player.surface`、`player.tracks` 或 `vbox.files.pick` 提升体验）。

## 8. 供人使用的审查要点

审 AI 生成的插件时，优先看这些地方，而不是逐行看样式：

- 清单与权限是否一致且最小化；`net` 是否过宽。
- 是否出现 `fetch`/`<video>`/`<iframe>`/`eval`/远程资源/`localStorage` 等禁用项（全局搜索）。
- 播放、下载、存储的失败分支是否处理；卸载是否清理表面、句柄与监听。
- 是否把规划能力当成已实现；是否用被禁止的方式「降级」。
- 登录、Cookie、站点风控相关代码是否合规；是否有静默下载/后台播放。
- 打包产物是否干净、路径是否相对、是否包含 mock。
- 是否在真实宿主或等价环境里走过一遍关键路径（至少导入 + 打开页面 + 一项核心能力）。

## 9. 可复制的 `AGENTS.md` 模板

把下面内容放进插件仓库根目录，让后续的 AI 会话先读规则再动手：

```markdown
# 插件仓库 AI 规则

本仓库是 VBox 应用型插件。VBox 宿主把插件作为 HTML 应用运行在沙箱 iframe 中。

## 必读

- docs/plugins/spec.md（插件规范，最高优先级）
- docs/plugins/vbox-api.d.ts（唯一的 API 类型来源，已复制到 src/vbox-api.d.ts）
- docs/plugins/manual.md（Vite/主题/播放/下载/滤镜/存储示例）
- docs/plugins/ai-development.md（本规则的完整版）

如果这些文件不在仓库内，先向用户索要最新版本；不要凭记忆写 API。

## 硬性规则

- 仅使用 `window.vbox` 的 API；禁止 fetch/XHR/WebSocket、localStorage/IndexedDB/document.cookie、eval/new Function/WASM/Worker、远程 CDN/字体/图片、iframe/embed 登录页。
- 网络只用 `vbox.net.*`；图片只用 `vbox.media.image`；下载只用 `vbox.download`；滤镜只用已安装包的 id；存储只用 `vbox.storage`。
- 不修改 VBox 源码，不依赖 VBox 内部 CSS/组件；UI 只用主题 token。
- 清单权限最小化；`net` 逐主机列出，禁止宽泛通配。
- 能力是否可用先用 `vbox.supports()` 检查并提供降级；`player.embed`、`player.surface`、`player.tracks`、`player.controls`、`danmaku`、`media.prefetch`、`media.stream`、`files.pick`、`auth.login`、`filters` 均已实现，但仍需按能力检测并准备降级。
- 不得绕过登录、验证码、风控、DRM、付费墙；不得读取 Cookie/令牌。
- 使用 hash 路由与 `base: './'`；Vue 只用预编译 SFC，不使用运行时模板编译。
- 所有监听/定时器/观察者/播放句柄/表面句柄在卸载时清理。
- 交付前运行 `npm run build`，并按 ai-development.md 第 5 节自查；汇报时写明未验证项。
```

## 10. 可复用的提示词

**实现新页面/功能**

```text
你在开发一个 VBox 应用型插件。先阅读仓库中的 docs/plugins/spec.md、vbox-api.d.ts、manual.md、ai-development.md，并遵守其中的硬性规则。
需求：<用一两句话描述页面与操作>
涉及站点接口：<URL / 返回结构 / 是否需要登录>
请先列出：需要的能力与权限、是否存在规划能力、降级方案。
然后实现，最后运行构建，并按 ai-development.md 第 7 节格式汇报。
不要编造 API；类型里没有的能力先向我确认。
```

**审查现有插件**

```text
请按 docs/plugins/ai-development.md 第 5 节和第 8 节审查这个插件。
重点检查：禁用 API、权限/白名单最小化、CSP、播放/下载/存储的失败分支、卸载清理、是否误用规划能力、打包产物是否干净。
按「问题 - 位置 - 风险 - 修复建议」列出，不要改代码（除非我要求）。
```

**安全专项检查**

```text
只做安全审查：查找绕过登录/验证码/风控/DRM 的逻辑、Cookie/令牌读写、把敏感信息写入存储或日志、伪装请求头、静默后台播放或批量下载、危险的外部跳转、远程资源/内联脚本。
同时确认 `net` 白名单是否过宽、是否可能把数据发往非预期主机。给出风险等级和最小修复方案。
```
