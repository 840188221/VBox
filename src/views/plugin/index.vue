<!-- 应用插件页面：在沙箱 iframe 中运行插件的 HTML 应用。
     宿主负责：创建运行时会话、注入 boot/SDK、postMessage 桥接 window.vbox 能力、
     同步 VBox 主题 token、原生播放覆盖层、下载任务与开发模式调试。 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '@/api'
import PlayerPane from '@/components/PlayerPane.vue'
import PluginDanmaku from '@/components/PluginDanmaku.vue'
import PluginPlayerControls from '@/components/PluginPlayerControls.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlaybackStore } from '@/store/playback'
import { usePluginsStore } from '@/store/plugins'
import { useUiStore } from '@/store/ui'
import { copyToClipboard } from '@/utils/clipboard'
import type {
  DownloadAction,
  DownloadStartPayload,
  DownloadTask,
  DanmakuOverlayItem,
  ExtSessionInfo,
  PlayerState,
  PluginInfo,
  PluginDanmakuConfig,
  PluginPlayerControlQuality,
  PluginPlayerControlsAction,
  PluginPlayerControlsConfig,
} from '@/types'

type PlaybackState = 'idle' | 'opening' | 'playing' | 'paused' | 'ended' | 'error'

interface RpcError extends Error {
  code: string
  details?: unknown
}

interface PlayerHandle {
  id: string
  state: PlaybackState
  ready: Promise<void>
  lastProgressAt: number
  mode: 'overlay' | 'embedded'
}

interface PluginDownloadEntry {
  url: string
  title: string
  task?: DownloadTask
  fingerprint?: string
}

interface PluginMessage {
  source?: string
  type?: string
  id?: string | number
  method?: string
  params?: Record<string, unknown>
}

const route = useRoute()
const router = useRouter()
const ui = useUiStore()
const playback = usePlaybackStore()
const plugins = usePluginsStore()
const embeddedPlayer = usePlayer()

const key = computed(() => String(route.params.key ?? ''))
const page = computed(() => String(route.params.page ?? ''))
const session = ref<ExtSessionInfo | null>(null)
const localBase = ref('')
const loading = ref(true)
const errorText = ref('')
const iframeEl = ref<HTMLIFrameElement | null>(null)
const pluginPageEl = ref<HTMLElement | null>(null)

const pluginControls = ref<{ id: string; config: PluginPlayerControlsConfig } | null>(null)
const pluginControlsTick = ref(0)
const pluginFullscreen = ref(false)
let controlsSeq = 0

const pluginDanmaku = ref<{ id: string; config: PluginDanmakuConfig } | null>(null)
let danmakuSeq = 0

const overlayVisible = ref(false)
const playerTitle = ref('')
const playerPane = ref<InstanceType<typeof PlayerPane> | null>(null)
const embedStageEl = ref<HTMLElement | null>(null)
let activeHandle: PlayerHandle | null = null
let handleSeq = 0
let sdkReady = false
let loadSeq = 0
let embeddedActive = false
const pluginEmbeddedActive = ref(false)
let lastEmbeddedRect: Record<string, unknown> | null = null
let embeddedObserver: ResizeObserver | null = null
let playerOp: Promise<unknown> = Promise.resolve()
let embedFreezeActive = false
let embedFreezeInFlight = false
let embedFreezeToken = 0
let embedResumeOnEnd = false
let embedResumeHandleId = ''
let embedVisibility: Promise<void> = Promise.resolve()

function setEmbedVisible(visible: boolean): Promise<void> {
  const task = embedVisibility.then(
    () => embeddedPlayer.setVisible(visible),
    () => embeddedPlayer.setVisible(visible),
  )
  embedVisibility = task.catch(() => {})
  return task
}

function resetEmbedFreeze(): void {
  embedFreezeToken += 1
  embedFreezeActive = false
  embedFreezeInFlight = false
  embedResumeOnEnd = false
  embedResumeHandleId = ''
}

async function resumeEmbedIfNeeded(): Promise<void> {
  const shouldResume = embedResumeOnEnd
  const handleId = embedResumeHandleId
  embedResumeOnEnd = false
  embedResumeHandleId = ''
  if (!shouldResume) return
  if (!embeddedActive || activeHandle?.mode !== 'embedded' || activeHandle?.id !== handleId) return
  const status = playback.snapshot.status
  if (status === 'idle' || status === 'ended' || status === 'error') return
  try {
    await api.playerPlay()
  } catch {
    // 恢复播放失败时由下一次状态事件体现
  }
}

function enqueuePlayerOp<T>(operation: () => Promise<T> | T): Promise<T> {
  const task = playerOp.then(operation)
  playerOp = task.then(
    () => undefined,
    () => undefined,
  )
  return task
}

const downloads = new Map<string, PluginDownloadEntry>()
let downloadTimer: number | undefined
/** 防止同一会话并发打开多个登录窗口。 */
let authLoginPending = false

const entryPath = computed(() => {
  const current = session.value
  if (!current) return ''
  return current.entry.split('/').map(encodeURIComponent).join('/')
})

const iframeSrc = computed(() => {
  const current = session.value
  const base = current?.devBase || localBase.value
  if (!current || !base) return ''
  const hash = page.value ? `#/${encodeURIComponent(page.value)}` : ''
  return `${base.replace(/\/+$/, '')}/ext/${encodeURIComponent(current.sessionId)}/${entryPath.value}${hash}`
})

function rpcError(code: string, message: string, details?: unknown): RpcError {
  const error = new Error(message) as RpcError
  error.code = code
  error.details = details
  return error
}

function serializeError(error: unknown): { code: string; message: string; details?: unknown } {
  if (error && typeof error === 'object' && 'code' in error) {
    const coded = error as RpcError
    return {
      code: typeof coded.code === 'string' ? coded.code : 'E_INTERNAL',
      message: coded.message || '插件调用失败',
      ...(coded.details !== undefined ? { details: coded.details } : {}),
    }
  }
  const text = api.formatError(error)
  const match = /^([A-Z][A-Z0-9_]+):\s*(.+)$/s.exec(text)
  if (match) return { code: match[1], message: match[2] }
  return { code: 'E_INTERNAL', message: text || '插件调用失败' }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function requireSession(): ExtSessionInfo {
  const current = session.value
  if (!current) throw rpcError('E_NOT_READY', '插件会话尚未就绪')
  return current
}

function requirePermission(permission: string): ExtSessionInfo {
  const current = requireSession()
  if (!current.permissions.includes(permission)) {
    throw rpcError('E_PERMISSION', `插件清单未声明 ${permission} 权限`)
  }
  return current
}

function sendToPlugin(message: Record<string, unknown>) {
  iframeEl.value?.contentWindow?.postMessage(message, '*')
}

function reply(id: string | number, result: unknown) {
  sendToPlugin({ source: 'vbox-host', type: 'reply', id, ok: true, result })
}

function replyError(id: string | number, error: unknown) {
  sendToPlugin({ source: 'vbox-host', type: 'reply', id, ok: false, error: serializeError(error) })
}

function sendEvent(event: string, payload: unknown) {
  sendToPlugin({ source: 'vbox-host', type: 'event', event, payload })
}

/* ---------------- 主题 token 同步 ---------------- */

function collectThemeTokens(): Record<string, string> {
  const names = new Set<string>()
  const scan = (rules: CSSRuleList | undefined) => {
    if (!rules) return
    for (const rule of Array.from(rules)) {
      const withChildren = rule as CSSRule & { cssRules?: CSSRuleList }
      if (withChildren.cssRules) scan(withChildren.cssRules)
      const text = rule.cssText ?? ''
      const regex = /(--[a-zA-Z0-9_-]+)\s*:/g
      let match: RegExpExecArray | null
      while ((match = regex.exec(text))) {
        if (!match[1].startsWith('--vbox-hole-')) names.add(match[1])
      }
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      scan(sheet.cssRules)
    } catch {
      // 跨域样式表不可读，跳过
    }
  }
  if (!names.size) {
    for (const name of [
      '--bg',
      '--surface',
      '--surface-card',
      '--text',
      '--text-regular',
      '--text-muted',
      '--text-strong',
      '--border',
      '--border-light',
      '--accent',
      '--accent-hover',
      '--accent-contrast',
      '--danger',
      '--success',
      '--warning',
      '--info',
      '--radius-sm',
      '--radius-md',
      '--radius-lg',
      '--shadow-1',
      '--shadow-2',
      '--font-mono',
    ]) {
      names.add(name)
    }
  }
  const style = getComputedStyle(document.documentElement)
  const tokens: Record<string, string> = {}
  for (const name of names) {
    const value = style.getPropertyValue(name).trim()
    if (value) tokens[name] = value
  }
  return tokens
}

function sendTheme() {
  if (!sdkReady) return
  sendEvent('theme', { mode: ui.resolvedMode, tokens: collectThemeTokens() })
}

watch(
  () => [ui.resolvedMode, ui.hue, ui.acrylic],
  async () => {
    await nextTick()
    sendTheme()
  },
)

/* ---------------- 会话生命周期 ---------------- */

function clearSessionFilters() {
  void api.pluginClearSessionFilters().catch(() => {})
}

function closeCurrentSession() {
  const current = session.value
  session.value = null
  pluginControls.value = null
  pluginControlsTick.value = 0
  pluginDanmaku.value = null
  clearSessionFilters()
  if (current) {
    void api.appPluginSessionClose(current.sessionId).catch(() => {})
  }
}

async function init() {
  const target = key.value
  const seq = ++loadSeq
  pluginControls.value = null
  pluginControlsTick.value = 0
  pluginDanmaku.value = null
  clearSessionFilters()
  void stopPluginPlayback(false)
  stopDownloadPolling()
  downloads.clear()
  closeCurrentSession()
  sdkReady = false
  loading.value = true
  errorText.value = ''
  if (!target) {
    loading.value = false
    errorText.value = '缺少插件标识'
    return
  }
  try {
    const info = await api.appPluginSessionOpen(target)
    if (seq !== loadSeq) {
      void api.appPluginSessionClose(info.sessionId).catch(() => {})
      return
    }
    if (!info.devBase) {
      const base = await api.localBase()
      if (!base) throw new Error('本地服务尚未启动')
      if (seq !== loadSeq) {
        void api.appPluginSessionClose(info.sessionId).catch(() => {})
        return
      }
      localBase.value = base.replace(/\/+$/, '')
    }
    session.value = info
  } catch (error) {
    if (seq === loadSeq) errorText.value = api.formatError(error)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(key, () => {
  void init()
})

/* ---------------- 原生播放覆盖层 ---------------- */

function mapPlaybackState(status: string): PlaybackState {
  if (status === 'buffering') return 'playing'
  if (
    status === 'idle' ||
    status === 'opening' ||
    status === 'playing' ||
    status === 'paused' ||
    status === 'ended' ||
    status === 'error'
  ) {
    return status
  }
  return 'playing'
}

function sendPlayerEvent(handleId: string, event: string, data?: unknown) {
  sendEvent('player', { handleId, event, ...(data !== undefined ? { data } : {}) })
}

function setHandleState(handle: PlayerHandle, state: PlaybackState) {
  if (handle.state === state) return
  handle.state = state
  sendPlayerEvent(handle.id, 'state', state)
  if (state === 'ended') sendPlayerEvent(handle.id, 'ended')
  if (state === 'error') {
    const message = (playback.snapshot as PlayerState & { error?: string }).error ?? '播放失败'
    sendPlayerEvent(handle.id, 'error', { code: 'E_PLAYER', message })
  }
}

function isHandleLive(handle: PlayerHandle | null): handle is PlayerHandle {
  if (!handle) return false
  return handle.mode === 'embedded' ? embeddedActive : overlayVisible.value
}

watch(
  () => [playback.snapshot.status, playback.snapshot.videoReady] as const,
  ([status, videoReady]) => {
    const handle = activeHandle
    if (!isHandleLive(handle)) return
    // 切换内嵌播放时，旧会话关闭或新会话初始化会短暂回到 idle；
    // 这时不能把 idle 发给新句柄，否则插件的 rect 追踪器会停止、视频画面丢失。
    if (status === 'idle') return
    // 首帧真正输出前不要报 playing：插件据此隐藏封面，过早隐藏会在开洞前露底闪烁。
    const effective =
      (status === 'playing' || status === 'buffering') && !videoReady
        ? 'opening'
        : mapPlaybackState(status)
    if (effective === 'playing') {
      // 等下一帧宿主先把视频洞打开再通知插件隐藏封面，避免先露底闪一下。
      const targetHandle = handle
      window.requestAnimationFrame(() => {
        if (activeHandle !== targetHandle || !isHandleLive(targetHandle)) return
        setHandleState(targetHandle, 'playing')
      })
      return
    }
    setHandleState(handle, effective)
  },
)

watch(
  () => [playback.snapshot.positionSec, playback.snapshot.durationSec],
  () => {
    const handle = activeHandle
    if (!isHandleLive(handle)) return
    if (handle.state !== 'playing' && handle.state !== 'paused') return
    const now = performance.now()
    if (now - handle.lastProgressAt < 200) return
    handle.lastProgressAt = now
    const time = playback.snapshot.positionSec ?? 0
    const duration = playback.snapshot.durationSec || 0
    sendPlayerEvent(handle.id, 'progress', {
      time,
      duration: duration > 0 ? duration : null,
      percent: duration > 0 ? Math.min(100, Math.max(0, (time / duration) * 100)) : null,
    })
  },
)

async function stopPluginPlayback(notifySdk: boolean): Promise<void> {
  resetEmbedFreeze()
  const handle = activeHandle
  if (handle) {
    activeHandle = null
    if (notifySdk) {
      handle.state = 'idle'
      sendPlayerEvent(handle.id, 'state', 'idle')
    }
  }
  const wasOverlay = overlayVisible.value
  if (wasOverlay) overlayVisible.value = false

  if (embeddedActive) {
    embeddedActive = false
    pluginEmbeddedActive.value = false
    lastEmbeddedRect = null
    try {
      await setEmbedVisible(false)
    } catch {
      // 原生窗口可能已关闭
    }
    embeddedPlayer.stopRectSync()
    try {
      await embeddedPlayer.close()
    } catch {
      // 播放器已卸载时忽略
    }
    const stage = embedStageEl.value
    if (stage) {
      stage.style.left = '0px'
      stage.style.top = '0px'
      stage.style.width = '0px'
      stage.style.height = '0px'
      stage.style.clipPath = ''
      stage.style.setProperty('-webkit-clip-path', '')
    }
  }

  if (wasOverlay) {
    await nextTick()
    const pane = playerPane.value
    if (pane) {
      try {
        await pane.close()
      } catch {
        // 播放器已卸载时忽略
      }
    }
  }
}

function stopFromOverlay() {
  void stopPluginPlayback(true)
}

function buildPlayHeaders(source: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {}
  const rawHeaders = asRecord(source.headers)
  if (rawHeaders) {
    for (const [name, value] of Object.entries(rawHeaders)) {
      if (typeof value === 'string') headers[name] = value
    }
  }
  const referer = asString(source.referer)
  const userAgent = asString(source.userAgent)
  if (referer) headers.Referer = referer
  if (userAgent) headers['User-Agent'] = userAgent
  return headers
}

function intersectCssRect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.width, b.x + b.width)
  const y1 = Math.min(a.y + a.height, b.y + b.height)
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

function resetEmbeddedStage(): void {
  const stage = embedStageEl.value
  if (stage) {
    stage.style.left = '0px'
    stage.style.top = '0px'
    stage.style.width = '0px'
    stage.style.height = '0px'
    stage.style.clipPath = ''
    stage.style.setProperty('-webkit-clip-path', '')
  }
  if (stage) embeddedPlayer.syncRect(stage, { full: null, clip: null })
}

/** 把插件 iframe 里上报的「完整元素矩形 + 可见裁剪矩形」换算成宿主坐标并同步。 */
function applyEmbeddedRect(rect: Record<string, unknown> | null): void {
  const stage = embedStageEl.value
  const frame = iframeEl.value
  if (!stage || !frame || !rect) {
    resetEmbeddedStage()
    return
  }
  const fr = frame.getBoundingClientRect()
  const x = Number(rect.x)
  const y = Number(rect.y)
  const width = Number(rect.width)
  const height = Number(rect.height)
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) {
    resetEmbeddedStage()
    return
  }
  // 完整矩形：决定 mpv 画面尺寸/位置（不裁剪到 iframe/视口，超出部分靠裁切）。
  const full = { x: fr.left + x, y: fr.top + y, width, height }
  // 可见裁剪矩形：来自 SDK 对 overflow 祖先 + iframe 视口的求交，并再与 iframe 求交。
  const rawClip = asRecord(rect.clip)
  let clip = full
  if (rawClip) {
    const cx = Number(rawClip.x)
    const cy = Number(rawClip.y)
    const cw = Number(rawClip.width)
    const ch = Number(rawClip.height)
    if ([cx, cy, cw, ch].every(Number.isFinite)) {
      clip = { x: fr.left + cx, y: fr.top + cy, width: Math.max(0, cw), height: Math.max(0, ch) }
    }
  }
  clip = intersectCssRect(clip, { x: fr.left, y: fr.top, width: fr.width, height: fr.height })
  clip = intersectCssRect(clip, {
    x: 0,
    y: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  })
  const visibleClip = clip.width >= 1 && clip.height >= 1 ? clip : null
  const rawRadius = Number(rect.radius)
  const radius = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 0

  stage.style.left = `${full.x}px`
  stage.style.top = `${full.y}px`
  stage.style.width = `${full.width}px`
  stage.style.height = `${full.height}px`
  if (visibleClip) {
    const top = Math.max(0, visibleClip.y - full.y)
    const left = Math.max(0, visibleClip.x - full.x)
    const right = Math.max(0, full.x + full.width - (visibleClip.x + visibleClip.width))
    const bottom = Math.max(0, full.y + full.height - (visibleClip.y + visibleClip.height))
    const clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`
    stage.style.clipPath = clipPath
    stage.style.setProperty('-webkit-clip-path', clipPath)
  } else {
    stage.style.clipPath = 'inset(100%)'
    stage.style.setProperty('-webkit-clip-path', 'inset(100%)')
  }
  embeddedPlayer.syncRect(stage, { full, clip: visibleClip, radius })
}

function refreshEmbeddedRect() {
  if (!embeddedActive) return
  applyEmbeddedRect(lastEmbeddedRect)
}

/**
 * 滚动降级：iframe 内检测到滚动时立刻暂停、隐藏原生画面并抓一帧返回给插件，
 * 由插件在自己的 DOM 里同步覆盖冻结帧（随页面滚动/溢出裁剪零延迟）；
 * 滚动结束后按最新洞位置恢复并继续播放。
 */
async function beginEmbedFreeze(): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (embedFreezeActive || embedFreezeInFlight) return null
  if (!embeddedActive || activeHandle?.mode !== 'embedded' || !activeHandle) return null
  const snap = playback.snapshot
  if (
    !snap.videoReady ||
    !['playing', 'paused', 'buffering', 'ended'].includes(snap.status)
  ) {
    return null
  }
  embedFreezeInFlight = true
  embedResumeHandleId = activeHandle.id
  embedResumeOnEnd = !snap.paused && (snap.status === 'playing' || snap.status === 'buffering')
  const token = ++embedFreezeToken
  // 立即关洞，不再等截图完成：避免滚动一开始旧洞位置滞后错位。
  void setEmbedVisible(false)
  const pendingPause = embedResumeOnEnd
    ? api.playerPause().catch(() => {})
    : Promise.resolve()
  let frame: Awaited<ReturnType<typeof api.playerCaptureFrame>> = null
  try {
    frame = await api.playerCaptureFrame()
  } catch {
    frame = null
  }
  await pendingPause
  if (token !== embedFreezeToken) return null
  embedFreezeInFlight = false
  if (!frame?.dataUrl || !embeddedActive || activeHandle?.mode !== 'embedded') {
    if (embeddedActive && activeHandle?.mode === 'embedded') {
      await setEmbedVisible(true)
    }
    await resumeEmbedIfNeeded()
    return null
  }
  embedFreezeActive = true
  return { dataUrl: frame.dataUrl, width: frame.width ?? 0, height: frame.height ?? 0 }
}

async function endEmbedFreeze(): Promise<void> {
  embedFreezeToken += 1
  const wasHidden = embedFreezeActive || embedFreezeInFlight
  embedFreezeActive = false
  embedFreezeInFlight = false
  if (wasHidden && embeddedActive && activeHandle?.mode === 'embedded') {
    applyEmbeddedRect(lastEmbeddedRect)
    await setEmbedVisible(true)
  }
  await resumeEmbedIfNeeded()
}

async function handlePlayerScroll(params: Record<string, unknown>): Promise<unknown> {
  requirePermission('player')
  const phase = asString(params.phase)
  if (phase === 'precapture') {
    if (!embeddedActive || activeHandle?.mode !== 'embedded') return null
    if (embedFreezeActive || embedFreezeInFlight) return null
    const snap = playback.snapshot
    if (
      !snap.videoReady ||
      !['playing', 'paused', 'buffering', 'ended'].includes(snap.status)
    ) {
      return null
    }
    try {
      const frame = await api.playerCaptureFrame()
      if (!frame?.dataUrl) return null
      return { dataUrl: frame.dataUrl, width: frame.width ?? 0, height: frame.height ?? 0 }
    } catch {
      return null
    }
  }
  if (phase === 'start') return beginEmbedFreeze()
  if (phase === 'end') {
    const fresh = asRecord(params.rect)
    if (fresh && embeddedActive && activeHandle?.mode === 'embedded') {
      lastEmbeddedRect = fresh
      applyEmbeddedRect(fresh)
    }
    await endEmbedFreeze()
    return null
  }
  return null
}

/**
 * mpv 以主窗口表面渲染后，亚克力半透明外壳会透出视频表面的黑色。
 * 普通 PlayerPane 在 open() 里会调用 markSurfaceOwned；内嵌播放直接走 usePlayer，
 * 这里同样补上，让外壳改用不透明主题色，避免整页出现黑色蒙层。
 */
function markSurfaceOwned(): void {
  // mpv 接管主窗口表面后必须用不透明外壳，否则亚克力会透出 mpv 的黑底形成蒙层。
  if (/Windows/i.test(navigator.userAgent)) {
    document.documentElement.classList.add('player-shell-solid')
    return
  }
  document.documentElement.classList.add('player-shell-solid')
}

async function startPluginPlay(params: Record<string, unknown>): Promise<unknown> {
  const current = requirePermission('player')
  const source = asRecord(params.source)
  const url = asString(source?.url)
  if (!source || !/^https?:\/\//i.test(url)) {
    throw rpcError('E_INVALID_ARGUMENT', 'player.play 需要有效的视频 URL')
  }
  const options = asRecord(params.options) ?? {}
  const embedded = options.embedded === true
  const decryptKey = asString(source?.decryptKey) || undefined
  if (activeHandle) await stopPluginPlayback(true)
  const handle: PlayerHandle = {
    id: `ph-${++handleSeq}`,
    state: 'opening',
    ready: Promise.resolve(),
    lastProgressAt: 0,
    mode: embedded ? 'embedded' : 'overlay',
  }
  activeHandle = handle
  playerTitle.value = asString(source.title) || current.name
  const startSec =
    typeof source.startSec === 'number' && Number.isFinite(source.startSec) && source.startSec > 0
      ? source.startSec
      : 0
  const applyVolume = async (): Promise<void> => {
    if (options.muted === true) {
      await api.playerSetMute(true).catch(() => {})
    }
    if (typeof options.volume === 'number' && Number.isFinite(options.volume)) {
      const volume = Math.min(100, Math.max(0, options.volume))
      await api.playerSetVolume(volume).catch(() => {})
    }
  }
  if (embedded) {
    await nextTick()
    markSurfaceOwned()
    embeddedActive = true
    pluginEmbeddedActive.value = true
    lastEmbeddedRect = asRecord(options.rect)
    applyEmbeddedRect(lastEmbeddedRect)
    try {
      await setEmbedVisible(!embedFreezeActive && !embedFreezeInFlight)
    } catch {
      // 原生窗口尚未就绪时由状态流程兜底
    }
    handle.ready = embeddedPlayer.open(url, buildPlayHeaders(source), startSec, null, false, decryptKey).then(
      () => {
        void applyVolume()
      },
      (error) => {
        if (activeHandle?.id !== handle.id) return
        if (handle.state !== 'error') {
          handle.state = 'error'
          sendPlayerEvent(handle.id, 'state', 'error')
          sendPlayerEvent(handle.id, 'error', serializeError(error))
        }
      },
    )
    return { handleId: handle.id, state: 'opening', embedded: true }
  }
  overlayVisible.value = true
  await nextTick()
  const pane = playerPane.value
  if (!pane) {
    activeHandle = null
    overlayVisible.value = false
    throw rpcError('E_INTERNAL', '播放器组件未就绪')
  }
  handle.ready = pane.open(url, buildPlayHeaders(source), startSec, { decryptKey }).then(
    () => {
      void applyVolume()
    },
    (error) => {
      if (activeHandle?.id !== handle.id) return
      if (handle.state !== 'error') {
        handle.state = 'error'
        sendPlayerEvent(handle.id, 'state', 'error')
        sendPlayerEvent(handle.id, 'error', serializeError(error))
      }
      activeHandle = null
      overlayVisible.value = false
      const currentPane = playerPane.value
      if (currentPane) void currentPane.close().catch(() => {})
    },
  )
  return { handleId: handle.id, state: 'opening' }
}

interface PluginFilterPack {
  id: string
  name: string
  kind: 'shader' | 'lavfi' | 'bundle'
  version: string
  description: string
  author: string
  enabled: boolean
}

function isFilterPlugin(plugin: PluginInfo): boolean {
  return (
    plugin.status !== 'error' &&
    (plugin.shaders.length > 0 || plugin.videoFilters.length > 0 || plugin.audioFilters.length > 0)
  )
}

function filterPackKind(plugin: PluginInfo): PluginFilterPack['kind'] {
  const hasShader = plugin.shaders.length > 0
  const hasFilter = plugin.videoFilters.length > 0 || plugin.audioFilters.length > 0
  if (hasShader && hasFilter) return 'bundle'
  if (hasShader) return 'shader'
  if (hasFilter) return 'lavfi'
  return plugin.type === 'shader' ? 'shader' : plugin.type === 'filter' ? 'lavfi' : 'bundle'
}

async function handleFiltersCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  requirePermission('filters')
  if (method === 'list') {
    const overview = await api.pluginOverview()
    if (overview.disabled) return []
    return overview.plugins
      .filter(isFilterPlugin)
      .slice()
      .sort((a, b) => a.order - b.order)
      .map<PluginFilterPack>((plugin) => ({
        id: plugin.id,
        name: plugin.name || plugin.id,
        kind: filterPackKind(plugin),
        version: plugin.version || '',
        description: plugin.description || '',
        author: plugin.author || '',
        // `enabled` is the global VBox toggle; plugins may still attach a
        // globally disabled pack to their own session.
        enabled: plugin.enabled,
      }))
  }
  if (method === 'clear') {
    await api.pluginClearSessionFilters()
    return undefined
  }
  if (method === 'apply') {
    const raw = params.packIds
    if (!Array.isArray(raw)) {
      throw rpcError('E_INVALID_ARGUMENT', 'filters.apply 需要 packIds 数组')
    }
    const ids: string[] = []
    for (const item of raw) {
      if (typeof item !== 'string' || !item.trim()) {
        throw rpcError('E_INVALID_ARGUMENT', 'packIds 必须是非空字符串数组')
      }
      if (!ids.includes(item)) ids.push(item)
    }
    if (!ids.length) {
      await api.pluginClearSessionFilters()
      return undefined
    }
    const overview = await api.pluginOverview()
    if (overview.disabled) throw rpcError('E_NOT_FOUND', '当前 VBox 已禁用滤镜插件')
    const installed = new Map(overview.plugins.map((plugin) => [plugin.id, plugin]))
    for (const id of ids) {
      const plugin = installed.get(id)
      if (!plugin || !isFilterPlugin(plugin)) {
        throw rpcError('E_NOT_FOUND', `滤镜包不存在或未安装: ${id}`)
      }
    }
    try {
      await api.pluginSetSessionFilters(ids)
    } catch (error) {
      const text = api.formatError(error)
      if (/不存在|未安装|不可用|不包含滤镜/.test(text)) {
        throw rpcError('E_NOT_FOUND', text)
      }
      throw error
    }
    return undefined
  }
  throw rpcError('E_NOT_SUPPORTED', `filters.${method} 尚未支持`)
}

const PLUGIN_CONTROL_BUTTONS = [
  'prev',
  'play',
  'next',
  'replay',
  'loop',
  'episodes',
  'intro',
  'outro',
  'danmaku',
  'enhance',
  'quality',
  'rate',
  'volume',
  'fullscreen',
] as const
const PLUGIN_CONTROL_BUTTON_SET = new Set<string>(PLUGIN_CONTROL_BUTTONS)

function normalizePlayerControlsPatch(raw: Record<string, unknown>): PluginPlayerControlsConfig {
  const out: PluginPlayerControlsConfig = {}
  const has = (key: string) => Object.prototype.hasOwnProperty.call(raw, key)
  if (has('buttons')) {
    if (!Array.isArray(raw.buttons)) {
      throw rpcError('E_INVALID_ARGUMENT', 'player.controls 的 buttons 必须是字符串数组')
    }
    const next: string[] = []
    for (const item of raw.buttons) {
      if (typeof item !== 'string' || !PLUGIN_CONTROL_BUTTON_SET.has(item)) {
        throw rpcError('E_INVALID_ARGUMENT', `不支持的播放器控制按钮: ${String(item)}`)
      }
      if (!next.includes(item)) next.push(item)
    }
    out.buttons = next
  }
  if (has('episodes')) {
    if (!Array.isArray(raw.episodes) || raw.episodes.length > 2000) {
      throw rpcError('E_INVALID_ARGUMENT', 'player.controls 的 episodes 必须是不超过 2000 项的数组')
    }
    out.episodes = raw.episodes.map((item) => {
      const row = asRecord(item)
      if (!row) throw rpcError('E_INVALID_ARGUMENT', 'episodes 项必须是对象')
      return { title: typeof row.title === 'string' ? row.title.slice(0, 200) : '' }
    })
  }
  if (has('activeEpisode')) {
    const value = Number(raw.activeEpisode)
    if (!Number.isFinite(value)) {
      throw rpcError('E_INVALID_ARGUMENT', 'activeEpisode 必须是数字')
    }
    out.activeEpisode = Math.trunc(value)
  }
  if (has('qualities')) {
    if (!Array.isArray(raw.qualities) || raw.qualities.length > 32) {
      throw rpcError('E_INVALID_ARGUMENT', 'player.controls 的 qualities 必须是不超过 32 项的数组')
    }
    out.qualities = raw.qualities.map((item) => {
      const row = asRecord(item)
      if (!row) throw rpcError('E_INVALID_ARGUMENT', 'qualities 项必须是对象')
      const id = typeof row.id === 'string' ? row.id.trim() : ''
      const label = typeof row.label === 'string' ? row.label.trim() : ''
      if (!id || !label) throw rpcError('E_INVALID_ARGUMENT', 'qualities 项需要非空 id 与 label')
      const quality: PluginPlayerControlQuality = {
        id: id.slice(0, 200),
        label: label.slice(0, 80),
      }
      if (typeof row.detail === 'string' && row.detail.trim()) {
        quality.detail = row.detail.trim().slice(0, 120)
      }
      if (typeof row.badge === 'string' && row.badge.trim()) {
        quality.badge = row.badge.trim().slice(0, 24)
      }
      return quality
    })
  }
  if (has('activeQuality')) {
    if (typeof raw.activeQuality !== 'string') {
      throw rpcError('E_INVALID_ARGUMENT', 'activeQuality 必须是字符串')
    }
    out.activeQuality = raw.activeQuality.slice(0, 200)
  }
  if (has('loop')) {
    if (typeof raw.loop !== 'boolean') throw rpcError('E_INVALID_ARGUMENT', 'loop 必须是布尔值')
    out.loop = raw.loop
  }
  if (has('danmaku')) {
    if (typeof raw.danmaku !== 'boolean') {
      throw rpcError('E_INVALID_ARGUMENT', 'danmaku 必须是布尔值')
    }
    out.danmaku = raw.danmaku
  }
  for (const key of ['introSec', 'outroSec'] as const) {
    if (!has(key)) continue
    const value = raw[key]
    if (value === null) {
      out[key] = null
    } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      out[key] = value
    } else {
      throw rpcError('E_INVALID_ARGUMENT', `${key} 必须是非负数字或 null`)
    }
  }
  if (has('hidden')) {
    if (typeof raw.hidden !== 'boolean') {
      throw rpcError('E_INVALID_ARGUMENT', 'hidden 必须是布尔值')
    }
    out.hidden = raw.hidden
  }
  return out
}

function createPlayerControlsConfig(
  raw: Record<string, unknown>,
  sessionInfo: ExtSessionInfo,
): PluginPlayerControlsConfig {
  const explicitButtons = Object.prototype.hasOwnProperty.call(raw, 'buttons')
  const patch = normalizePlayerControlsPatch(raw)
  const defaults: PluginPlayerControlsConfig = {
    buttons: explicitButtons
      ? patch.buttons
      : PLUGIN_CONTROL_BUTTONS.filter(
          (key) => key !== 'enhance' || sessionInfo.permissions.includes('filters'),
        ),
    episodes: [],
    activeEpisode: -1,
    qualities: [],
    activeQuality: '',
    loop: false,
    danmaku: false,
    introSec: null,
    outroSec: null,
    hidden: false,
  }
  const next = { ...defaults, ...patch }
  if (explicitButtons && next.buttons?.includes('enhance')) requirePermission('filters')
  return next
}

function updatePlayerControlsConfig(
  current: PluginPlayerControlsConfig,
  raw: Record<string, unknown>,
): PluginPlayerControlsConfig {
  const next = { ...current, ...normalizePlayerControlsPatch(raw) }
  if (next.buttons?.includes('enhance')) requirePermission('filters')
  return next
}

/* ---------------- 弹幕叠加层（danmaku 能力） ---------------- */

const DANMAKU_MAX_ITEMS = 10000

function normalizeDanmakuMode(value: unknown): DanmakuOverlayItem['mode'] {
  if (value === 'rtl' || value === 'ltr' || value === 'top' || value === 'bottom') return value
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value === 4) return 'bottom'
    if (value === 5) return 'top'
  }
  return 'rtl'
}

function normalizeDanmakuColor(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return `#${(Math.floor(value) & 0xffffff).toString(16).padStart(6, '0')}`
  }
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 32) return undefined
  if (/^#[0-9a-f]{3,8}$/i.test(text) || /^rgba?\([\d.,\s%]+\)$/i.test(text) || /^[a-z]{3,20}$/i.test(text)) {
    return text
  }
  return undefined
}

function normalizeDanmakuItems(value: unknown): DanmakuOverlayItem[] {
  if (!Array.isArray(value) || value.length > DANMAKU_MAX_ITEMS) {
    throw rpcError('E_INVALID_ARGUMENT', `danmaku items 必须是不超过 ${DANMAKU_MAX_ITEMS} 项的数组`)
  }
  const out: DanmakuOverlayItem[] = []
  for (const item of value) {
    const row = asRecord(item)
    if (!row) throw rpcError('E_INVALID_ARGUMENT', 'danmaku item 必须是对象')
    const text = asString(row.text).trim().slice(0, 200)
    if (!text) continue
    const timeMs = Number(row.timeMs)
    if (!Number.isFinite(timeMs) || timeMs < 0) {
      throw rpcError('E_INVALID_ARGUMENT', 'danmaku item 需要非负的 timeMs')
    }
    const next: DanmakuOverlayItem = {
      timeMs: Math.floor(timeMs),
      text,
      mode: normalizeDanmakuMode(row.mode),
    }
    if (typeof row.id === 'string' && row.id) next.id = row.id.slice(0, 120)
    const color = normalizeDanmakuColor(row.color)
    if (color) next.color = color
    if (typeof row.fontSize === 'number' && Number.isFinite(row.fontSize)) {
      next.fontSize = Math.min(64, Math.max(8, row.fontSize))
    }
    out.push(next)
  }
  return out
}

function danmakuNumber(value: unknown, min: number, max: number, label: string): number {
  const num = Number(value)
  if (!Number.isFinite(num)) throw rpcError('E_INVALID_ARGUMENT', `${label} 必须是数字`)
  return Math.min(max, Math.max(min, num))
}

function normalizeDanmakuPatch(
  current: PluginDanmakuConfig,
  raw: Record<string, unknown>,
): PluginDanmakuConfig {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(raw, key)
  let next: PluginDanmakuConfig = { ...current, items: current.items }
  if (has('items')) {
    next.items = normalizeDanmakuItems(raw.items)
    next.epoch = current.epoch + 1
  }
  if (has('append')) {
    const added = normalizeDanmakuItems(raw.append)
    const merged = next.items.slice()
    const seen = new Set(merged.map((item) => (item.id ? `id:${item.id}` : `${item.timeMs}:${item.text}`)))
    for (const item of added) {
      const key = item.id ? `id:${item.id}` : `${item.timeMs}:${item.text}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
    if (merged.length > DANMAKU_MAX_ITEMS) {
      throw rpcError('E_INVALID_ARGUMENT', `danmaku 总条目不能超过 ${DANMAKU_MAX_ITEMS}`)
    }
    next.items = merged
  }
  if (has('enabled')) {
    if (typeof raw.enabled !== 'boolean') throw rpcError('E_INVALID_ARGUMENT', 'enabled 必须是布尔值')
    next.enabled = raw.enabled
  }
  if (has('speed')) next.speed = danmakuNumber(raw.speed, 30, 1000, 'speed')
  if (has('fontSize')) next.fontSize = danmakuNumber(raw.fontSize, 8, 64, 'fontSize')
  if (has('opacity')) next.opacity = danmakuNumber(raw.opacity, 0, 1, 'opacity')
  return next
}

async function handleDanmakuCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  requirePermission('player')
  if (method === 'mount') {
    if (pluginDanmaku.value) throw rpcError('E_BUSY', '弹幕叠加层已挂载')
    const raw = asRecord(params.options) ?? {}
    const config: PluginDanmakuConfig = {
      items: normalizeDanmakuItems(raw.items ?? []),
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      speed: raw.speed === undefined ? 150 : danmakuNumber(raw.speed, 30, 1000, 'speed'),
      fontSize: raw.fontSize === undefined ? 16 : danmakuNumber(raw.fontSize, 8, 64, 'fontSize'),
      opacity: raw.opacity === undefined ? 1 : danmakuNumber(raw.opacity, 0, 1, 'opacity'),
      epoch: 1,
    }
    const id = `dm-${++danmakuSeq}`
    pluginDanmaku.value = { id, config }
    return { danmakuId: id }
  }
  if (method === 'update') {
    const current = pluginDanmaku.value
    const danmakuId = asString(params.danmakuId)
    if (!current || current.id !== danmakuId) {
      throw rpcError('E_NOT_FOUND', '弹幕叠加层句柄已失效')
    }
    const patch = asRecord(params.patch) ?? {}
    pluginDanmaku.value = {
      id: current.id,
      config: normalizeDanmakuPatch(current.config, patch),
    }
    return undefined
  }
  if (method === 'destroy') {
    const current = pluginDanmaku.value
    if (current && current.id === asString(params.danmakuId)) pluginDanmaku.value = null
    return undefined
  }
  throw rpcError('E_NOT_SUPPORTED', `danmaku.${method} 尚未支持`)
}

async function handlePlayerControlsCall(
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  requirePermission('player')
  if (method === 'mount') {
    if (pluginControls.value) throw rpcError('E_BUSY', '播放器控制条已挂载')
    const rawOptions = asRecord(params.options) ?? {}
    const config = createPlayerControlsConfig(rawOptions, requireSession())
    const id = `pc-${++controlsSeq}`
    pluginControls.value = { id, config }
    pluginControlsTick.value = 0
    return { controlsId: id }
  }
  if (method === 'update') {
    const current = pluginControls.value
    const controlsId = asString(params.controlsId)
    if (!current || current.id !== controlsId) {
      throw rpcError('E_NOT_FOUND', '播放器控制条句柄已失效')
    }
    const patch = asRecord(params.patch) ?? {}
    const config = updatePlayerControlsConfig(current.config, patch)
    pluginControls.value = { id: current.id, config }
    return undefined
  }
  if (method === 'activity') {
    const current = pluginControls.value
    if (current && current.id === asString(params.controlsId)) {
      pluginControlsTick.value += 1
    }
    return undefined
  }
  if (method === 'destroy') {
    const current = pluginControls.value
    if (current && current.id === asString(params.controlsId)) {
      pluginControls.value = null
      pluginControlsTick.value = 0
      clearSessionFilters()
    }
    return undefined
  }
  throw rpcError('E_NOT_SUPPORTED', `player.controls.${method} 尚未支持`)
}

function sendControlsAction(action: Record<string, unknown>): void {
  const current = pluginControls.value
  if (!current) return
  sendEvent('player-controls', { controlsId: current.id, action })
}

async function togglePluginFullscreen(): Promise<void> {
  const target = pluginPageEl.value
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else if (target?.requestFullscreen) {
      await target.requestFullscreen()
    }
  } catch (error) {
    ElMessage.error(api.formatError(error))
  }
}

function onFullscreenChange(): void {
  pluginFullscreen.value = !!pluginPageEl.value && document.fullscreenElement === pluginPageEl.value
}

async function handlePluginControlsAction(action: PluginPlayerControlsAction): Promise<void> {
  const current = pluginControls.value
  if (!current || action.controlsId !== current.id) return
  try {
    switch (action.type) {
      case 'toggle':
        await embeddedPlayer.togglePause()
        break
      case 'seek': {
        const sec = Number(action.value)
        if (!Number.isFinite(sec) || sec < 0) return
        await embeddedPlayer.seek(sec)
        break
      }
      case 'volume': {
        const value = Math.min(100, Math.max(0, Math.round(Number(action.value) || 0)))
        await embeddedPlayer.setVolume(value)
        sendControlsAction({
          type: 'volume',
          value,
          muted: value > 0 ? false : playback.snapshot.muted,
        })
        break
      }
      case 'mute': {
        const next = !playback.snapshot.muted
        await embeddedPlayer.setMute(next)
        sendControlsAction({ type: 'mute', muted: next })
        break
      }
      case 'rate': {
        const rate = Number(action.value)
        if (!Number.isFinite(rate)) return
        await embeddedPlayer.setRate(Math.min(4, Math.max(0.25, rate)))
        break
      }
      case 'fullscreen':
        await togglePluginFullscreen()
        break
      default: {
        const { controlsId: _controlsId, ...forwarded } = action
        sendControlsAction(forwarded)
        break
      }
    }
  } catch (error) {
    ElMessage.error(api.formatError(error))
  }
}

async function handlePlayerPlay(params: Record<string, unknown>): Promise<unknown> {
  // 同一时刻只允许一路原生播放；串行化 play 请求，后一次调用接管前一次。
  return enqueuePlayerOp(() => startPluginPlay(params))
}

function handlePlayerRect(params: Record<string, unknown>): void {
  requirePermission('player')
  const handle = activeHandle
  const handleId = asString(params.handleId)
  if (!handle || handle.id !== handleId || handle.mode !== 'embedded') return
  const rect = asRecord(params.rect)
  lastEmbeddedRect = rect
  applyEmbeddedRect(rect)
}

async function handlePlayerControl(params: Record<string, unknown>): Promise<void> {
  requirePermission('player')
  const handle = activeHandle
  const handleId = asString(params.handleId)
  if (!handle || handle.id !== handleId) {
    throw rpcError('E_INVALID_ARGUMENT', '播放器句柄已失效')
  }
  await handle.ready
  if (!activeHandle || activeHandle.id !== handleId) {
    throw rpcError('E_INVALID_ARGUMENT', '播放器句柄已失效')
  }
  const action = asString(params.action)
  const value = params.value
  switch (action) {
    case 'play':
      await api.playerPlay()
      break
    case 'pause':
      await api.playerPause()
      break
    case 'toggle':
      await api.playerTogglePause()
      break
    case 'seek': {
      const sec = Number(value)
      if (!Number.isFinite(sec) || sec < 0) throw rpcError('E_INVALID_ARGUMENT', 'seek 需要非负秒数')
      await api.playerSeek(sec)
      break
    }
    case 'setVolume': {
      const volume = Number(value)
      if (!Number.isFinite(volume)) throw rpcError('E_INVALID_ARGUMENT', 'setVolume 需要数字')
      await api.playerSetVolume(Math.min(100, Math.max(0, volume)))
      break
    }
    case 'setMuted':
      await api.playerSetMute(Boolean(value))
      break
    case 'stop':
      await enqueuePlayerOp(() => stopPluginPlayback(true))
      break
    default:
      throw rpcError('E_INVALID_ARGUMENT', `未知的播放器操作: ${action}`)
  }
}

/* ---------------- 下载桥接 ---------------- */

function pluginSiteKey(current: ExtSessionInfo) {
  return `plugin:${current.pluginId}`
}

function toSdkTask(task: DownloadTask, entry?: PluginDownloadEntry): Record<string, unknown> {
  return {
    id: task.id,
    title: entry?.title || task.name || task.epTitle || '',
    url: entry?.url ?? '',
    status: task.status,
    progress: {
      receivedBytes: task.downloadedBytes ?? 0,
      totalBytes: task.sizeBytes ?? null,
      percent: typeof task.progress === 'number' ? task.progress : null,
      speedBytesPerSec: task.speedBps ?? null,
    },
    createdAt: task.createdAt,
    completedAt: task.status === 'completed' ? (task.updatedAt ?? task.createdAt) : null,
    error: task.error ?? '',
  }
}

function stopDownloadPolling() {
  if (downloadTimer !== undefined) {
    window.clearInterval(downloadTimer)
    downloadTimer = undefined
  }
}

function ensureDownloadPolling(active: boolean) {
  if (active) {
    if (downloadTimer !== undefined) return
    downloadTimer = window.setInterval(() => {
      void syncDownloads(true).catch(() => {})
    }, 1000)
  } else {
    stopDownloadPolling()
  }
}

async function syncDownloads(emitEvents: boolean): Promise<DownloadTask[]> {
  const current = session.value
  if (!current) throw rpcError('E_NOT_READY', '插件会话尚未就绪')
  const siteKey = pluginSiteKey(current)
  const all = await api.downloadList()
  const mine = all.filter((task) => task.siteKey === siteKey)
  let hasActive = false
  for (const task of mine) {
    const entry = downloads.get(task.id) ?? { url: '', title: task.name || task.epTitle || '' }
    downloads.set(task.id, entry)
    entry.task = task
    const fingerprint = `${task.status}|${task.progress}|${task.downloadedBytes ?? ''}|${
      task.sizeBytes ?? ''
    }|${task.speedBps ?? ''}|${task.error ?? ''}`
    if (emitEvents && entry.fingerprint !== fingerprint) {
      sendEvent('download', { task: toSdkTask(task, entry) })
    }
    entry.fingerprint = fingerprint
    if (task.status === 'queued' || task.status === 'downloading' || task.status === 'paused') {
      hasActive = true
    }
  }
  ensureDownloadPolling(hasActive)
  return mine
}

async function handleDownloadCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  const current = requirePermission('download')
  if (method === 'create') {
    const request = asRecord(params.request)
    const url = asString(request?.url)
    const title = asString(request?.title).trim()
    if (!request || !/^https?:\/\//i.test(url)) {
      throw rpcError('E_INVALID_ARGUMENT', 'download.create 需要有效的 URL')
    }
    if (!title) throw rpcError('E_INVALID_ARGUMENT', 'download.create 需要 title')
    const headers = buildPlayHeaders(request)
    const payload: DownloadStartPayload = {
      siteKey: pluginSiteKey(current),
      siteName: current.name,
      name: title,
      epTitle: title,
      cover: asString(request.cover) || undefined,
      url,
      headers: Object.keys(headers).length ? headers : undefined,
      decryptKey: asString(request.decryptKey) || undefined,
      priority: 0,
    }
    const task = await api.downloadStart(payload)
    const entry: PluginDownloadEntry = { url, title, task }
    downloads.set(task.id, entry)
    ensureDownloadPolling(
      task.status === 'queued' || task.status === 'downloading' || task.status === 'paused',
    )
    void syncDownloads(true).catch(() => {})
    return toSdkTask(task, entry)
  }
  if (method === 'list') {
    const mine = await syncDownloads(false)
    return mine.map((task) => toSdkTask(task, downloads.get(task.id)))
  }
  if (method === 'get') {
    const id = asString(params.id)
    if (!id) throw rpcError('E_INVALID_ARGUMENT', 'download.get 需要 id')
    const mine = await syncDownloads(false)
    const task = mine.find((item) => item.id === id)
    if (!task) throw rpcError('E_NOT_FOUND', '下载任务不存在')
    return toSdkTask(task, downloads.get(id))
  }
  if (method === 'control') {
    const id = asString(params.id)
    const action = asString(params.action)
    if (!id) throw rpcError('E_INVALID_ARGUMENT', 'download.control 需要 id')
    if (!['pause', 'resume', 'cancel', 'retry'].includes(action)) {
      throw rpcError('E_INVALID_ARGUMENT', `未知的下载操作: ${action}`)
    }
    const before = downloads.get(id)
    const known = await syncDownloads(false)
    if (!before && !known.some((task) => task.id === id)) {
      throw rpcError('E_NOT_FOUND', '下载任务不存在')
    }
    const tasks = await api.downloadControl(id, action as DownloadAction)
    const updated = tasks.find((task) => task.id === id)
    if (updated) {
      const entry = downloads.get(id) ?? { url: '', title: updated.name || updated.epTitle || '' }
      entry.task = updated
      downloads.set(id, entry)
    }
    await syncDownloads(true).catch(() => {})
    if (action === 'cancel' && !updated) {
      if (before?.task) {
        const cancelled = { ...toSdkTask(before.task, before), status: 'cancelled' }
        sendEvent('download', { task: cancelled })
        return cancelled
      }
      throw rpcError('E_NOT_FOUND', '下载任务不存在')
    }
    const task = updated ?? known.find((item) => item.id === id)
    if (!task) throw rpcError('E_NOT_FOUND', '下载任务不存在')
    return toSdkTask(task, downloads.get(id))
  }
  throw rpcError('E_NOT_SUPPORTED', `download.${method} 尚未支持`)
}

/* ---------------- 其他 RPC ---------------- */

function buildImageProxy(params: Record<string, unknown>): string {
  requirePermission('media')
  const source = asRecord(params.source)
  const url = asString(source?.url)
  if (!source || !/^https?:\/\//i.test(url)) {
    throw rpcError('E_INVALID_ARGUMENT', 'media.image 需要有效的 URL')
  }
  const base = localBase.value
  if (!base) throw rpcError('E_NOT_READY', '本地服务尚未启动')
  const current = requireSession()
  const query = new URLSearchParams({ url, sid: current.sessionId })
  const headers = asRecord(source.headers)
  const referer =
    asString(source.referer) ||
    asString(headers?.Referer) ||
    asString(headers?.referer)
  const userAgent =
    asString(source.userAgent) ||
    asString(headers?.['User-Agent']) ||
    asString(headers?.['user-agent'])
  if (referer) query.set('ref', referer)
  if (userAgent) query.set('ua', userAgent)
  return `${base}/img?${query.toString()}`
}

async function handleMediaStream(params: Record<string, unknown>) {
  requirePermission('media')
  const source = asRecord(params.source)
  const url = asString(source?.url)
  if (!source || !/^https?:\/\//i.test(url)) {
    throw rpcError('E_INVALID_ARGUMENT', 'media.stream 需要有效的 URL')
  }
  const current = requireSession()
  const result = await api.appPluginMediaStream(current.sessionId, source)
  return {
    url: result.url,
    sessionId: result.sessionId,
    expiresAt: result.expiresAt,
  }
}

async function handleMediaStreamRelease(params: Record<string, unknown>) {
  requirePermission('media')
  const token = asString(params.sessionId)
  if (!token) throw rpcError('E_INVALID_ARGUMENT', 'media.stream release 需要 sessionId')
  const current = requireSession()
  await api.appPluginMediaStreamRelease(current.sessionId, token)
  return undefined
}

async function handleUiCall(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (method === 'toast') {
    const message = asString(params.message)
    if (!message) return undefined
    const options = asRecord(params.options)
    const type = asString(options?.type)
    ui.notify(
      message,
      type === 'success' || type === 'warning' || type === 'error' ? type : 'info',
    )
    return undefined
  }
  if (method === 'confirm') {
    const options = asRecord(params.options) ?? {}
    const message = asString(options.message) || '确定要继续吗？'
    const title = asString(options.title) || 'VBox'
    try {
      await ElMessageBox.confirm(message, title, {
        confirmButtonText: asString(options.confirmText) || '确定',
        cancelButtonText: asString(options.cancelText) || '取消',
        type: options.danger ? 'warning' : 'info',
        showClose: false,
        closeOnClickModal: false,
      })
      return true
    } catch {
      return false
    }
  }
  if (method === 'copyText') {
    const text = asString(params.text)
    if (!text) throw rpcError('E_INVALID_ARGUMENT', 'copyText 需要非空文本')
    await copyToClipboard(text)
    return undefined
  }
  if (method === 'openUrl') {
    const url = asString(params.url)
    if (!/^https?:\/\//i.test(url)) throw rpcError('E_INVALID_ARGUMENT', '只允许打开 http(s) 链接')
    await api.pluginOpenUrl(url)
    return undefined
  }
  throw rpcError('E_NOT_SUPPORTED', `ui.${method} 尚未支持`)
}

async function dispatchRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
  const current = requireSession()
  switch (method) {
    case 'net.request':
      requirePermission('net')
      return api.appPluginNetRequest(current.sessionId, params.request as Record<string, unknown>)
    case 'media.image':
      return buildImageProxy(params)
    case 'media.stream':
      return handleMediaStream(params)
    case 'media.streamRelease':
      return handleMediaStreamRelease(params)
    case 'player.play':
      return handlePlayerPlay(params)
    case 'player.scroll':
      return handlePlayerScroll(params)
    case 'player.rect':
      handlePlayerRect(params)
      return undefined
    case 'player.controls.mount':
    case 'player.controls.update':
    case 'player.controls.activity':
    case 'player.controls.destroy':
      return handlePlayerControlsCall(method.split('.')[2], params)
    case 'danmaku.mount':
    case 'danmaku.update':
    case 'danmaku.destroy':
      return handleDanmakuCall(method.split('.')[1], params)
    case 'player.mount':
      throw rpcError('E_NOT_SUPPORTED', '内嵌播放器表面尚未开放（规划中）')
    case 'player.handle':
      await handlePlayerControl(params)
      return undefined
    case 'download.create':
    case 'download.list':
    case 'download.get':
    case 'download.control':
      return handleDownloadCall(method.split('.')[1], params)
    case 'filters.list':
    case 'filters.apply':
    case 'filters.clear':
      return handleFiltersCall(method.split('.')[1], params)
    case 'storage.get':
      return api.appPluginStorageGet(current.sessionId, asString(params.key))
    case 'storage.set':
      await api.appPluginStorageSet(current.sessionId, asString(params.key), params.value)
      return undefined
    case 'storage.remove':
      await api.appPluginStorageRemove(current.sessionId, asString(params.key))
      return undefined
    case 'storage.clear':
      await api.appPluginStorageClear(current.sessionId)
      return undefined
    case 'storage.keys':
      return api.appPluginStorageKeys(current.sessionId)
    case 'auth.openLogin': {
      requirePermission('auth')
      if (authLoginPending) throw rpcError('E_BUSY', '已有登录窗口正在进行中')
      const options = asRecord(params.options) ?? {}
      authLoginPending = true
      try {
        const ok = await api.appPluginAuthOpenLogin(current.sessionId, options)
        return { success: ok }
      } finally {
        authLoginPending = false
      }
    }
    case 'auth.status':
      requirePermission('auth')
      return api.appPluginAuthStatus(current.sessionId)
    case 'auth.logout':
      requirePermission('auth')
      await api.appPluginAuthLogout(current.sessionId)
      return undefined
    case 'ui.toast':
    case 'ui.confirm':
    case 'ui.copyText':
    case 'ui.openUrl':
      return handleUiCall(method.split('.')[1], params)
    case 'log': {
      const level = asString(params.level)
      const args = Array.isArray(params.args) ? params.args : []
      const fn =
        level === 'error'
          ? console.error
          : level === 'warn'
            ? console.warn
            : level === 'debug'
              ? console.debug
              : console.info
      fn.call(console, `[plugin:${current.pluginId}]`, ...args)
      return undefined
    }
    case 'theme.get':
      return { mode: ui.resolvedMode, tokens: collectThemeTokens() }
    default:
      throw rpcError('E_NOT_SUPPORTED', `未知的 SDK 方法: ${method}`)
  }
}

function onMessage(event: MessageEvent) {
  const frame = iframeEl.value
  if (!frame || event.source !== frame.contentWindow) return
  const data = event.data as PluginMessage | null
  if (!data || typeof data !== 'object' || data.source !== 'vbox-plugin') return
  if (data.type === 'ready') {
    sdkReady = true
    sendTheme()
    return
  }
  if (
    data.type !== 'call' ||
    (typeof data.id !== 'string' && typeof data.id !== 'number') ||
    typeof data.method !== 'string'
  ) {
    return
  }
  const id = data.id
  const params = asRecord(data.params) ?? {}
  void dispatchRpc(data.method, params).then(
    (result) => reply(id, result),
    (error) => replyError(id, error),
  )
}

function onIframeLoad() {
  sdkReady = false
  pluginControls.value = null
  pluginControlsTick.value = 0
  pluginDanmaku.value = null
  clearSessionFilters()
  if (embeddedActive) void stopPluginPlayback(true)
}

async function retry() {
  await init()
}

function goBack() {
  router.push('/settings')
}

let devChangedUnlisten: (() => void) | null = null

onMounted(() => {
  window.addEventListener('message', onMessage)
  window.addEventListener('resize', refreshEmbeddedRect)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  void init()
  void (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event')
      devChangedUnlisten = await listen<{ key?: string }>('ext:dev-changed', (event) => {
        if (event.payload?.key !== key.value) return
        void plugins.refresh()
        void init()
      })
    } catch {
      // 浏览器预览没有 Tauri 事件系统
    }
  })()
})

onBeforeUnmount(() => {
  loadSeq += 1
  devChangedUnlisten?.()
  devChangedUnlisten = null
  window.removeEventListener('message', onMessage)
  window.removeEventListener('resize', refreshEmbeddedRect)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  if (document.fullscreenElement === pluginPageEl.value) {
    void document.exitFullscreen().catch(() => {})
  }
  pluginControls.value = null
  pluginDanmaku.value = null
  pluginFullscreen.value = false
  embeddedObserver?.disconnect()
  embeddedObserver = null
  stopDownloadPolling()
  void stopPluginPlayback(false)
  closeCurrentSession()
  document.documentElement.classList.remove('player-shell-solid')
})

watch(iframeEl, (el, prev) => {
  if (prev) embeddedObserver?.unobserve(prev)
  if (!el) return
  if (!embeddedObserver && typeof ResizeObserver !== 'undefined') {
    embeddedObserver = new ResizeObserver(() => refreshEmbeddedRect())
  }
  embeddedObserver?.observe(el)
  refreshEmbeddedRect()
})
</script>

<template>
  <div ref="pluginPageEl" class="plugin-page">
    <div v-if="loading" class="plugin-page-state">
      <span class="plugin-page-spinner" aria-hidden="true" />
      <p>正在启动插件…</p>
    </div>

    <div v-else-if="errorText" class="plugin-page-state is-error">
      <p class="plugin-page-error-title">无法打开插件</p>
      <p class="plugin-page-error-text">{{ errorText }}</p>
      <div class="plugin-page-actions">
        <el-button type="primary" @click="retry">重试</el-button>
        <el-button @click="goBack">返回设置</el-button>
      </div>
    </div>

    <iframe
      v-if="session && !loading && !errorText"
      ref="iframeEl"
      class="plugin-frame"
      :src="iframeSrc"
      title="应用插件"
      :sandbox="session.devBase ? 'allow-scripts allow-same-origin' : 'allow-scripts'"
      allow="autoplay; fullscreen; picture-in-picture"
      referrerpolicy="no-referrer"
      @load="onIframeLoad"
    />

    <!-- 原生视频区的占位层：只提供位置同步（滚动冻结帧由插件 DOM 内同步绘制）。 -->
    <div ref="embedStageEl" class="plugin-embed-stage" aria-hidden="true" />

    <PluginDanmaku
      v-if="pluginDanmaku"
      :danmaku-id="pluginDanmaku.id"
      :config="pluginDanmaku.config"
      :active="pluginEmbeddedActive"
    />

    <PluginPlayerControls
      v-if="pluginControls"
      :controls-id="pluginControls.id"
      :config="pluginControls.config"
      :active="pluginEmbeddedActive"
      :fullscreen="pluginFullscreen"
      :activity-tick="pluginControlsTick"
      @action="handlePluginControlsAction"
    />

    <div v-if="overlayVisible" class="plugin-player-overlay" aria-label="插件播放器">
      <PlayerPane ref="playerPane" :title="playerTitle" :has-media="true" window-mode />
    </div>

    <Teleport to="body">
      <button
        v-if="overlayVisible"
        type="button"
        class="plugin-player-back"
        @click="stopFromOverlay"
      >
        返回插件
      </button>
    </Teleport>
  </div>
</template>

<style scoped>
.plugin-page {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: transparent;
}

.plugin-frame {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
}

.plugin-page-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  color: var(--text-regular);
  text-align: center;
}

.plugin-page-state p {
  margin: 0;
}

.plugin-page-error-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-strong);
}

.plugin-page-error-text {
  max-width: 520px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-muted);
  word-break: break-word;
}

.plugin-page-actions {
  display: flex;
  gap: 10px;
  margin-top: 4px;
}

.plugin-page-spinner {
  width: 26px;
  height: 26px;
  border: 2px solid var(--border, rgba(127, 127, 127, 0.25));
  border-top-color: var(--accent, #5b8cff);
  border-radius: 50%;
  animation: plugin-spin 0.9s linear infinite;
}

@keyframes plugin-spin {
  to {
    transform: rotate(360deg);
  }
}

.plugin-player-overlay {
  position: fixed;
  inset: 0;
  z-index: 130;
  background: #000;
}

/* 原生播放器的透明占位层：只提供尺寸与位置，画面由 mpv 通过视频洞绘制。 */
.plugin-embed-stage {
  position: fixed;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  z-index: 0;
  pointer-events: none;
}

.plugin-embed-snapshot {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}

.plugin-player-back {
  position: fixed;
  top: 18px;
  left: 18px;
  z-index: 2147483001;
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 14px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 999px;
  background: rgba(16, 18, 24, 0.72);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(12px);
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease;
}

.plugin-player-back:hover {
  background: rgba(16, 18, 24, 0.9);
  border-color: rgba(255, 255, 255, 0.4);
}
</style>
