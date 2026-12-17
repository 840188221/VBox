<!-- 应用插件页面：在沙箱 iframe 中运行插件的 HTML 应用。
     宿主负责：创建运行时会话、注入 boot/SDK、postMessage 桥接 window.vbox 能力、
     同步 VBox 主题 token、原生播放覆盖层、下载任务与开发模式调试。 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import * as api from '@/api'
import PlayerPane from '@/components/PlayerPane.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlaybackStore } from '@/store/playback'
import { usePluginsStore } from '@/store/plugins'
import { useUiStore } from '@/store/ui'
import { copyToClipboard } from '@/utils/clipboard'
import type {
  DownloadAction,
  DownloadStartPayload,
  DownloadTask,
  ExtSessionInfo,
  PlayerState,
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

const overlayVisible = ref(false)
const playerTitle = ref('')
const playerPane = ref<InstanceType<typeof PlayerPane> | null>(null)
const embedStageEl = ref<HTMLElement | null>(null)
const embedSnapshot = ref('')
let activeHandle: PlayerHandle | null = null
let handleSeq = 0
let sdkReady = false
let loadSeq = 0
let embeddedActive = false
let lastEmbeddedRect: Record<string, unknown> | null = null
let embeddedObserver: ResizeObserver | null = null
let playerOp: Promise<unknown> = Promise.resolve()
let embedFreezeActive = false
let embedFreezeInFlight = false
let embedFreezeToken = 0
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
  embedSnapshot.value = ''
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

function closeCurrentSession() {
  const current = session.value
  session.value = null
  if (current) {
    void api.appPluginSessionClose(current.sessionId).catch(() => {})
  }
}

async function init() {
  const target = key.value
  const seq = ++loadSeq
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
  () => playback.snapshot.status,
  (status) => {
    const handle = activeHandle
    if (!isHandleLive(handle)) return
    // 切换内嵌播放时，旧会话关闭或新会话初始化会短暂回到 idle；
    // 这时不能把 idle 发给新句柄，否则插件的 rect 追踪器会停止、视频画面丢失。
    if (status === 'idle') return
    setHandleState(handle, mapPlaybackState(status))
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

/** 把插件 iframe 里上报的占位元素矩形换算成窗口视口坐标并同步给原生播放器。 */
function applyEmbeddedRect(rect: Record<string, unknown> | null): void {
  const stage = embedStageEl.value
  if (!stage) return
  const frame = iframeEl.value
  if (!rect || !frame) {
    stage.style.left = '0px'
    stage.style.top = '0px'
    stage.style.width = '0px'
    stage.style.height = '0px'
    embeddedPlayer.syncRect(stage)
    return
  }
  const fr = frame.getBoundingClientRect()
  const x = Number(rect.x)
  const y = Number(rect.y)
  const width = Number(rect.width)
  const height = Number(rect.height)
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    stage.style.left = '0px'
    stage.style.top = '0px'
    stage.style.width = '0px'
    stage.style.height = '0px'
    embeddedPlayer.syncRect(stage)
    return
  }
  // 只允许落在插件 iframe 的可视区域内，避免插件借播放器洞遮挡其它界面。
  const left = Math.max(fr.left, Math.min(fr.right, fr.left + x))
  const top = Math.max(fr.top, Math.min(fr.bottom, fr.top + y))
  const right = Math.max(left, Math.min(fr.right, fr.left + x + width))
  const bottom = Math.max(top, Math.min(fr.bottom, fr.top + y + height))
  stage.style.left = `${left}px`
  stage.style.top = `${top}px`
  stage.style.width = `${Math.max(0, right - left)}px`
  stage.style.height = `${Math.max(0, bottom - top)}px`
  embeddedPlayer.syncRect(stage)
}

function refreshEmbeddedRect() {
  if (!embeddedActive) return
  applyEmbeddedRect(lastEmbeddedRect)
}

/**
 * 滚动降级：iframe 内开始滚动时抓一帧铺在视频洞里，并隐藏原生 mpv 窗口；
 * 原生画面只在滚动结束、位置校正后恢复，避免拖动时视频层跟手错位/露出。
 */
async function beginEmbedFreeze(): Promise<void> {
  if (embedFreezeActive || embedFreezeInFlight) return
  if (!embeddedActive || activeHandle?.mode !== 'embedded') return
  const snap = playback.snapshot
  if (
    !snap.videoReady ||
    !['playing', 'paused', 'buffering', 'ended'].includes(snap.status)
  ) {
    return
  }
  embedFreezeInFlight = true
  const token = ++embedFreezeToken
  let frame: Awaited<ReturnType<typeof api.playerCaptureFrame>> = null
  try {
    frame = await api.playerCaptureFrame()
  } catch {
    frame = null
  }
  if (token !== embedFreezeToken) return
  embedFreezeInFlight = false
  if (!frame?.dataUrl || !embeddedActive || activeHandle?.mode !== 'embedded') return
  embedFreezeActive = true
  embedSnapshot.value = frame.dataUrl
  await setEmbedVisible(false)
}

async function endEmbedFreeze(): Promise<void> {
  if (!embedFreezeActive && !embedFreezeInFlight) {
    embedSnapshot.value = ''
    return
  }
  embedFreezeToken += 1
  embedFreezeInFlight = false
  if (!embedFreezeActive) {
    embedSnapshot.value = ''
    return
  }
  embedFreezeActive = false
  if (embeddedActive && activeHandle?.mode === 'embedded') {
    applyEmbeddedRect(lastEmbeddedRect)
    await setEmbedVisible(true)
  }
  embedSnapshot.value = ''
}

async function handlePlayerScroll(params: Record<string, unknown>): Promise<void> {
  requirePermission('player')
  const phase = asString(params.phase)
  if (phase === 'start') await beginEmbedFreeze()
  else if (phase === 'end') await endEmbedFreeze()
}

/**
 * mpv 以主窗口表面渲染后，亚克力半透明外壳会透出视频表面的黑色。
 * 普通 PlayerPane 在 open() 里会调用 markSurfaceOwned；内嵌播放直接走 usePlayer，
 * 这里同样补上，让外壳改用不透明主题色，避免整页出现黑色蒙层。
 */
function markSurfaceOwned(): void {
  // Windows 上 mpv 仍画在主窗口原生表面、由透明 WebView 的挖洞露出视频；
  // 保留外壳的亚克力透明效果，不再把整个外壳切成实色。
  if (/Windows/i.test(navigator.userAgent)) {
    document.documentElement.classList.remove('player-shell-solid')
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
    lastEmbeddedRect = asRecord(options.rect)
    applyEmbeddedRect(lastEmbeddedRect)
    try {
      await setEmbedVisible(!embedFreezeActive && !embedFreezeInFlight)
    } catch {
      // 原生窗口尚未就绪时由状态流程兜底
    }
    handle.ready = embeddedPlayer.open(url, buildPlayHeaders(source), startSec).then(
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
  handle.ready = pane.open(url, buildPlayHeaders(source), startSec, {}).then(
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
  const query = new URLSearchParams({ url })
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
      throw rpcError('E_NOT_SUPPORTED', '媒体流代理尚未开放（规划中）')
    case 'player.play':
      return handlePlayerPlay(params)
    case 'player.scroll':
      await handlePlayerScroll(params)
      return undefined
    case 'player.rect':
      handlePlayerRect(params)
      return undefined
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
      throw rpcError('E_NOT_SUPPORTED', '滤镜能力尚未在插件运行时开放（规划中）')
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
    case 'auth.openLogin':
      throw rpcError('E_NOT_SUPPORTED', '账号登录桥尚未开放（规划中）')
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
  embeddedObserver?.disconnect()
  embeddedObserver = null
  stopDownloadPolling()
  void stopPluginPlayback(false)
  closeCurrentSession()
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
  <div class="plugin-page">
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

    <!-- 原生视频区的占位层：滚动降级时在这里铺一帧静态截图，位于 iframe 之下、背景之上。 -->
    <div ref="embedStageEl" class="plugin-embed-stage" aria-hidden="true">
      <img
        v-if="embedSnapshot"
        class="plugin-embed-snapshot"
        :src="embedSnapshot"
        alt=""
        draggable="false"
      />
    </div>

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
