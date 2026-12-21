# 第三方来源与许可声明

本插件（`hongguo-vbox`，VBox 插件 id `com.example.hongguo-vbox`）以 **GPL-3.0-only** 许可发布。
`src/protocol/` 下的协议端口代码改编或提取自以下采用 GPL-3.0-only 的上游项目 / 发布物；分发本插件源码或二进制产物时应遵守 GPL-3.0-only 的相应义务（提供对应源码、保留许可与声明等）。GPL-3.0 全文见 <https://www.gnu.org/licenses/gpl-3.0.html>。

## 上游来源

1. **aston314/hongguo-tv-releases**（<https://github.com/aston314/hongguo-tv-releases>）
   - 发布附件中的播放解析规则（`resolver-js` / `resolver-profile`，GPL-3.0-only 部分）以及 webOS 客户端包（`webos/service`）中的解析器逻辑。
   - 用作 `passport-sign`、`playback-v5-sign`、`playback-v5-carrier`、`playback-v5-constants`、`passport-sign-constants`、`device-pure`、`model-pure`、`mobile-playback-v5`、`single-*`、`resolver` 等模块的行为参考与算法来源；其中的常量表、签名算法、设备封装与解析流程按上游实现端口为纯浏览器兼容的 TypeScript。
   - 上游未提供独立的源码仓库许可证文件时，以发布物中标注的 GPL-3.0-only 代码部分为准；本插件不包含上游完整客户端、不含其安装包或未标注为 GPL-3.0-only 的资源。

2. **N3urda/hongguoTV**（commit `18c37c2`）与 **jackotom/hongguo-drama**（参考 `src/native/playback-signature.js` / `cover-url.js`）
   - `Signer.kt` / `AesV3.kt` / `V5Constants.kt`（其自身派生自 `drpys` commit `22261ad`）。
   - 用于 `src/protocol/playback-v5-sign.ts` 与 `src/protocol/playback-v5-carrier.ts` 的 v5 签名算法与常量（播放专用端口）。
   - 播放专用 551 Argus/Ladon 签名（原 `Argus.kt`，经 `jackotom/hongguo-drama` `playback-signature.js` 对照）端口为 `src/protocol/player-sign.ts`，`video_tab` 请求使用；封面 URL 规范化规则参考 `jackotom/hongguo-drama` `cover-url.js` 并在 `src/api/normalize.ts` 中实现。

3. **OOIUa/hongguo-android**（v0.8.0，commit `12e373137e33f0155cbc33484dfdfdfa632c9906`，GPL-3.0-only）
   - 匿名设备注册、完整 v5 查询与官方设备封装（`ttEncrypt` / `ttDecrypt`、`parseExactJSON`、官方签名自检向量等）。
   - 用于 `src/protocol/official-playback.ts`、`src/protocol/playback-v5-sign.ts`、`src/protocol/device-pure.ts` 及 `tests/fixtures/goldens.json` 中的测试向量。
   - MP4 CENC 解密与 `spade_a` 解包（`Mp4.java`、`Spade.java`、`Stream.java`）端口为宿主 `src-tauri/src/media_crypto.rs`，由 `player.play` / `media.stream` / `download.create` 共用；其自检向量收录在 Rust 单测与 `src-tauri/tests/fixtures/cenc_fixture.json`（fixture 结构参考 GPL-3.0-only 的 **hongguo-web** `mp4-fixture.js`）。
   - 书城推荐（`GuessFeed.kt`、`AppSource.signRecommendation`）、搜索与剧集详情（`Client.java` 的 `searchPage` / `getEpisodes` 调用链）、账号 / 收藏 / 历史（`CloudAccount.kt`）、评论（`EpisodeCommentModels.kt`）与弹幕（`DanmakuRepository.kt`）的端点与解析契约端口为 `src/api/`，推荐 / 通用 App 签名与首页推荐编排端口为 `src/protocol/recommend-sign.ts` 与 `src/services/recommend.ts`，搜索与详情编排端口为 `src/services/search.ts` 与 `src/services/detail.ts`，账号 / 收藏 / 点赞编排端口为 `src/services/account.ts`，观看历史与进度同步编排端口为 `src/services/history-sync.ts`，评论与弹幕编排端口为 `src/services/comments.ts` / `src/services/danmaku.ts`；对应夹具在 `tests/fixtures/api/`。写操作 payload 参考 **dawei233/hongguo-drama**（GPL-3.0-only）`src/native/account-extras.js` 的协议常量与字段。

## 第三方库

| 库 | 用途 | 运行时是否进入 `dist/` | 许可证 |
| --- | --- | --- | --- |
| `vue` | 预编译 SFC 界面运行时 | 是 | MIT |
| `element-plus` | 界面组件库（按钮 / 输入框 / 下拉选择 / 选项卡 / 标签 / 提示 / 空态 / 骨架屏）及其样式表 | 是 | MIT |
| `element-plus` 的运行时依赖 | `@ctrl/tinycolor`、`@element-plus/icons-vue`、`@floating-ui/dom`、`@popperjs/core`、`@vueuse/core`、`async-validator`、`dayjs`、`escape-html`、`lodash` / `lodash-es` / `lodash-unified`、`memoize-one`（MIT）；`normalize-wheel-es`（BSD-3-Clause） | 按需打包进 `dist/` | MIT / BSD-3-Clause |
| `@noble/hashes` | 离线测试 Node 侧 `vbox.crypto` 实现（MD5 / SHA-512） | 否（devDependency） | MIT |
| `@noble/ciphers` | 离线测试 Node 侧 `vbox.crypto` 实现（AES-CBC 无填充） | 否（devDependency） | MIT |
| `fflate` | 离线测试 Node 侧 `vbox.crypto` 实现与打包脚本（gzip / zip） | 否（devDependency；打包脚本只在本机运行） | MIT |
| `buffer` | 离线测试 Node 侧 `vbox.crypto` 的 Buffer polyfill | 否（devDependency） | MIT |

运行时加密原语（`md5` / `sha256` / `sha512` / `sm3` / AES-CBC / gzip / 随机数 / base64 / hex / Buffer / `parseExactJSON`）由 VBox 宿主注入的 `vbox.crypto` 提供，不随插件安装包分发。Element Plus 样式表随构建打包进 `dist/assets/index-*.css`，颜色 / 圆角 / 字体等由 VBox 主题 token 覆盖；图标使用插件自建的内联 SVG，不加载远程字体、图标字体或 CDN。

本插件自身新增代码（VBox 适配层、界面、样式、历史与展示辅助、测试）同样以 GPL-3.0-only 发布。沉浸式视频流与播放控件/选集/滤镜交互参考同仓库的 VBox 宿主与能力演示插件（`examples/plugins/hello-vbox` 的 `player.embed` 垂直视频流、主应用 `PlayerControls.vue` / `PlayerChrome.vue` / `EpisodeGrid.vue` 及 `vbox.filters` 能力），按插件沙箱与 `window.vbox` API 适配后编写。

## 测试向量与协议说明

- `tests/fixtures/goldens.json` 收录了公开上游实现与签名自检的确定性输出，仅用于离线回归测试，不进入安装包。
- 所有协议端点、主机白名单与签名流程均来自上述公开上游客户端的普通匿名解析行为；本插件不包含绕过登录、验证码、风控、DRM 或付费墙的逻辑。
- 本项目与红果短剧 / 抖音 / 字节跳动及其关联公司无任何隶属或授权关系；相关商标与内容归其权利人所有。请遵守目标站点服务条款与当地版权法律，仅用于学习与个人合法用途。
