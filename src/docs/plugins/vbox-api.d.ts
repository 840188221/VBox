/**
 * VBox 应用型插件 SDK 类型声明（插件规范 v1.0 目标契约）
 *
 * 用法：把本文件复制到插件工程的 src/vbox-api.d.ts（保持 .d.ts 后缀即可），
 * TypeScript 会自动获得 window.vbox 的类型；不需要 import。
 *
 * 注意：
 * - 本文件是规范的一部分，不是宿主已经实现完成的证据。标「规划」的能力
 *   需要宿主版本支持，运行时先用 vbox.supports() 检测。
 * - 仅声明公开桥接 API；插件不得直接调用 Tauri IPC 或浏览器原生网络。
 */

interface Window {
  /** 宿主在页面脚本执行前注入的只读 SDK 对象 */
  readonly vbox: VBoxSdk
}

/* ---------------- 基础元信息 ---------------- */

interface VBoxSdk {
  readonly app: VBoxAppInfo
  readonly theme: VBoxTheme
  readonly ui: VBoxUi
  readonly log: VBoxLog
  readonly net: VBoxNet
  readonly media: VBoxMedia
  readonly player: VBoxPlayer
  readonly download: VBoxDownload
  readonly filters: VBoxFilters
  readonly storage: VBoxStorage
  readonly auth: VBoxAuth
  /** 宿主是否实现某能力（不代表已授予对应权限） */
  supports(capability: VBoxCapability | string): boolean
}

interface VBoxAppInfo {
  /** 插件 id，与 plugin.json 一致 */
  readonly id: string
  readonly name: string
  readonly version: string
  /** 宿主实现的 SDK 版本（语义化版本） */
  readonly sdkVersion: string
  /** VBox 应用版本 */
  readonly hostVersion: string
  /** 是否以开发模式（未打包）加载 */
  readonly isDev: boolean
}

type VBoxCapability =
  | 'net'
  | 'media.image'
  | 'media.stream'
  | 'player.overlay'
  | 'player.embed'
  | 'player.surface'
  | 'download'
  | 'filters'
  | 'storage'
  | 'auth.login'
  | 'ui'
  | 'log'
  | 'theme'

/* ---------------- 错误 ---------------- */

type VBoxErrorCode =
  | 'E_PERMISSION_DENIED'
  | 'E_NOT_ALLOWED'
  | 'E_NOT_SUPPORTED'
  | 'E_INVALID_ARGUMENT'
  | 'E_NOT_FOUND'
  | 'E_BUSY'
  | 'E_TIMEOUT'
  | 'E_NETWORK'
  | 'E_HTTP'
  | 'E_DECODE'
  | 'E_CANCELLED'
  | 'E_PLAYER'
  | 'E_STORAGE_QUOTA'
  | 'E_INTERNAL'

/** 所有失败操作 reject 的错误形态；用 code 判断，不要解析 message 文本 */
interface VBoxError extends Error {
  readonly code: VBoxErrorCode
  readonly details?: Record<string, unknown>
}

/* ---------------- 主题 ---------------- */

type VBoxThemeMode = 'light' | 'dark'

interface VBoxTheme {
  readonly mode: VBoxThemeMode
  /** 当前设计 token 键值（键名以 -- 开头，只读快照） */
  readonly tokens: Readonly<Record<string, string>>
  /** 主题（亮暗或配色）变化时触发；返回取消监听函数 */
  onChange(listener: (mode: VBoxThemeMode) => void): () => void
}

/* ---------------- 宿主 UI / 日志 ---------------- */

type VBoxToastType = 'info' | 'success' | 'warning' | 'error'

interface VBoxToastOptions {
  type?: VBoxToastType
  /** 毫秒，默认 2500，范围 1500–8000 */
  duration?: number
}

interface VBoxConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  /** 确认按钮使用危险色 */
  danger?: boolean
}

interface VBoxUi {
  /** 轻提示，纯文本 */
  toast(message: string, options?: VBoxToastOptions): void
  /** 宿主原生确认框；点确定返回 true，取消/Esc/关闭返回 false */
  confirm(options: VBoxConfirmOptions): Promise<boolean>
  /** 复制文本到系统剪贴板 */
  copyText(text: string): Promise<void>
  /** 用系统默认浏览器打开 http(s) 链接（用户手势内调用） */
  openUrl(url: string): Promise<void>
}

interface VBoxLog {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

/* ---------------- 网络 ---------------- */

type VBoxHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD'
type VBoxResponseType = 'text' | 'json' | 'bytes'
type VBoxQueryValue = string | number | boolean | null | undefined

interface VBoxRequest {
  url: string
  method?: VBoxHttpMethod
  headers?: Record<string, string>
  /** 自动拼接到 URL 查询串；null / undefined 项跳过 */
  query?: Record<string, VBoxQueryValue>
  body?: string | ArrayBuffer | Uint8Array | URLSearchParams
  /** 默认 text；bytes 返回 ArrayBuffer；json 解析失败抛 E_DECODE */
  responseType?: VBoxResponseType
  /** 毫秒，默认 15000，最大 60000 */
  timeoutMs?: number
}

type VBoxRequestInit = Omit<VBoxRequest, 'url' | 'responseType'>

interface VBoxResponse<T = unknown> {
  status: number
  statusText: string
  /** 响应头，键名小写；set-cookie 不会暴露 */
  headers: Record<string, string>
  data: T
  /** 最终地址（跟随重定向后） */
  url: string
}

interface VBoxNet {
  /**
   * 发起 HTTP 请求。request() 对 4xx/5xx 不 reject，由插件检查 status；
   * 网络失败、超时、白名单外地址等仍然 reject。
   */
  request<T = string>(request: VBoxRequest): Promise<VBoxResponse<T>>
  /** request() 的便捷封装：返回解析后的 JSON；非 2xx 抛 E_HTTP */
  json<T = unknown>(url: string, init?: VBoxRequestInit): Promise<T>
  /** request() 的便捷封装：返回文本；非 2xx 抛 E_HTTP */
  text(url: string, init?: VBoxRequestInit): Promise<string>
}

/* ---------------- 媒体资源代理 ---------------- */

interface VBoxMediaSource {
  url: string
  /** 附加请求头；Cookie 由宿主按插件会话自动附带，禁止手动设置 */
  headers?: Record<string, string>
  referer?: string
  userAgent?: string
}

interface VBoxMediaStream {
  /** 可直接放进 <video> / hls.js 的宿主代理地址 */
  readonly url: string
  /** 过期时间（毫秒时间戳）；过期前可继续用，过期后需重新申请 */
  readonly expiresAt: number
  /** 立即失效该地址并释放宿主资源 */
  release(): void
}

interface VBoxMedia {
  /** 把远程图片转成宿主可用的地址（给 <img> / CSS background）；规划：首期 */
  image(source: string | VBoxMediaSource): Promise<string>
  /** 为 <video> / hls.js 申请带鉴权与 Range 的流代理（规划：v1.1） */
  stream(source: string | VBoxMediaSource): Promise<VBoxMediaStream>
}

/* ---------------- 播放器 ---------------- */

type VBoxFit = 'contain' | 'cover'

type VBoxPlaybackState =
  | 'idle'
  | 'opening'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error'

interface VBoxSubtitleTrack {
  url: string
  title?: string
  lang?: string
}

interface VBoxPlaySource {
  url: string
  headers?: Record<string, string>
  referer?: string
  userAgent?: string
  /** 覆盖层标题 / 下载或历史记录展示名 */
  title?: string
  /** 起播位置（秒），默认 0 */
  startSec?: number
  /** 外挂字幕（URL 需在 net 白名单内） */
  subtitles?: VBoxSubtitleTrack[]
}

interface VBoxPlayOptions {
  /** 画面填充方式，默认 contain；当前 player.embed 按比例完整显示，cover 由规划中的 player.surface 支持 */
  fit?: VBoxFit
  /** 默认 false */
  muted?: boolean
  /** 0–100，默认 100 */
  volume?: number
  /**
   * 传入插件页面中的占位元素时，VBox 把原生 mpv 画面绘制到该元素的位置
   * （内嵌元素模式，需 supports('player.embed')）。元素本身不渲染视频像素，
   * 插件 DOM 仍可叠加在视频上方；不传时使用 VBox 全屏播放覆盖层。
   */
  element?: HTMLElement
  /** 元素不可见时自动暂停，默认 true；仅 surface 使用 */
  autoPause?: boolean
}

interface VBoxPlaybackProgress {
  /** 当前播放位置（秒） */
  time: number
  /** 总时长（秒）；未知/直播为 null */
  duration: number | null
  /** 0–100；未知为 null */
  percent: number | null
}

interface VBoxPlaybackHandle {
  readonly id: string
  /** 读取当前状态 */
  readonly state: VBoxPlaybackState
  play(): Promise<void>
  pause(): Promise<void>
  toggle(): Promise<void>
  seek(seconds: number): Promise<void>
  setVolume(volume: number): Promise<void>
  setMuted(muted: boolean): Promise<void>
  stop(): Promise<void>
  on(event: 'state', listener: (state: VBoxPlaybackState) => void): () => void
  on(event: 'progress', listener: (progress: VBoxPlaybackProgress) => void): () => void
  on(event: 'ended', listener: () => void): () => void
  on(event: 'error', listener: (error: VBoxError) => void): () => void
}

interface VBoxSurfaceHandle extends VBoxPlaybackHandle {
  setFit(fit: VBoxFit): Promise<void>
  /** 保持表面与位置不变，替换片源（信息流换片用） */
  setSource(source: VBoxPlaySource): Promise<void>
  /** 停止播放并释放表面；之后该句柄不可再用 */
  destroy(): Promise<void>
}

interface VBoxPlayer {
  /**
   * 使用 VBox 自带的播放覆盖层播放（复用 mpv / 滤镜 / 字幕 / 音量体系）。
   * 同一时刻整个 VBox 只有一路原生播放：调用它会接管当前播放。
   * 传入 options.element 时改为内嵌原生画面模式，画面跟随该元素位置。
   */
  play(source: VBoxPlaySource, options?: VBoxPlayOptions): Promise<VBoxPlaybackHandle>
  /**
   * 在插件页面内嵌原生 mpv 画面（规划：v1.1）。
   * 传入页面中的占位元素，宿主把原生画面绘制到该元素的位置，并在
   * 滚动/动画/窗口缩放时自动同步矩形。元素本身不渲染视频像素。
   * 每个插件同时只能持有一个表面；重复 mount 会抛 E_BUSY。
   */
  mount(
    element: HTMLElement,
    source: VBoxPlaySource,
    options?: VBoxPlayOptions,
  ): Promise<VBoxSurfaceHandle>
}

/* ---------------- 下载 ---------------- */

interface VBoxDownloadRequest {
  url: string
  /** 任务展示名（必填） */
  title: string
  /** 封面 URL（需在 net 白名单内） */
  cover?: string
  headers?: Record<string, string>
  referer?: string
  userAgent?: string
}

interface VBoxDownloadProgress {
  receivedBytes: number
  /** 未知时为 null */
  totalBytes: number | null
  /** 0–100；未知时为 null */
  percent: number | null
  /** 字节/秒；未知时为 null */
  speedBytesPerSec: number | null
}

type VBoxDownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

interface VBoxDownloadTask {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly status: VBoxDownloadStatus
  readonly progress: VBoxDownloadProgress
  readonly createdAt: number
  readonly completedAt: number | null
  /** 失败原因；无错误时为空字符串 */
  readonly error: string
}

interface VBoxDownload {
  /** 创建下载任务；任务由 VBox 全局队列管理，插件页面关闭后继续 */
  create(request: VBoxDownloadRequest): Promise<VBoxDownloadTask>
  /** 本插件创建的任务 */
  list(): Promise<VBoxDownloadTask[]>
  /** 找不到或不属于本插件时返回 null */
  get(id: string): Promise<VBoxDownloadTask | null>
  pause(id: string): Promise<void>
  resume(id: string): Promise<void>
  cancel(id: string): Promise<void>
  /** 重试失败/取消的任务 */
  retry(id: string): Promise<void>
  /** 任务创建、状态或进度变化（进度节流）；返回取消监听函数 */
  onChange(listener: (task: VBoxDownloadTask) => void): () => void
}

/* ---------------- 滤镜 ---------------- */

type VBoxFilterKind = 'shader' | 'lavfi' | 'bundle'

interface VBoxFilterPack {
  readonly id: string
  readonly name: string
  readonly kind: VBoxFilterKind
  readonly version: string
  readonly description: string
  readonly author: string
  /** VBox 全局设置里是否已启用（仅供展示；插件 apply 不受此限制） */
  readonly enabled: boolean
}

/** 滤镜包（规划：v1.1） */
interface VBoxFilters {
  /** 已安装到 VBox 的滤镜资源包 */
  list(): Promise<VBoxFilterPack[]>
  /**
   * 设置插件会话附加的滤镜包（按数组顺序）。立即作用于当前原生播放会话，
   * 也会在之后本插件的原生播放中生效；不修改 VBox 全局滤镜设置。
   * 传入空数组等于 clear()。
   */
  apply(packIds: string[]): Promise<void>
  /** 移除插件会话附加的全部滤镜包（全局滤镜设置不变） */
  clear(): Promise<void>
}

/* ---------------- 存储 ---------------- */

interface VBoxStorage {
  /** 键不存在时返回 undefined；值按 JSON 反序列化 */
  get<T = unknown>(key: string): Promise<T | undefined>
  /** 写入 JSON 兼容值；undefined 不是合法值 */
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
  clear(): Promise<void>
  keys(): Promise<string[]>
}

/* ---------------- 登录（规划：v1.1） ---------------- */

interface VBoxAuthLoginOptions {
  /** 登录页 URL，必须在 net 白名单内 */
  url: string
  title?: string
}

interface VBoxAuth {
  /**
   * 打开宿主管理的登录窗口（独立 Cookie 容器）。用户自行完成登录后
   * 关闭窗口；Cookie 保存在宿主，插件无法读取，只会被宿主自动附带。
   * 登录结果需要插件自己发一个请求验证。
   */
  openLogin(options: VBoxAuthLoginOptions): Promise<void>
}
