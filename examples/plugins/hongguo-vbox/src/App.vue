<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { PlaybackOption } from './protocol/types'
import { createResolver, type Resolver } from './protocol/resolver'
import { createVboxHttp, getVbox } from './vbox-client'
import {
  DEFAULT_PREFS,
  MAX_HISTORY,
  STORAGE_KEY,
  emptyState,
  isCodecMode,
  parseStoredState,
  removeHistory as removeHistoryEntry,
  summarizeOptions,
  upsertHistory,
  type HistoryItem,
  type StoredState,
} from './history'
import {
  buildTitle,
  codecLabel,
  formatAllOptions,
  formatDuration,
  formatHostError,
  formatOptionText,
  formatResolution,
  formatTime,
  friendlyError,
  modeLabel,
  qualityLabel,
  stageLabel,
} from './format'

type Route = 'home' | 'history'
type CodecMode = 'default' | 'auto' | 'software'
interface QueryInput {
  vid: string
  codecMode: CodecMode
  contentType: string
}
interface ResolvedMeta extends QueryInput {
  at: number
}
interface ResolveErrorState {
  code: string
  stage: string
  message: string
}
interface PlaySession {
  key: string
  option: PlaybackOption
  vid: string
  embedded: boolean
  state: VBoxPlaybackState
  muted: boolean
}

const EXAMPLE_VID = '7698308076092279832'

const vbox = getVbox()
const available = !!vbox

function supports(capability: string): boolean {
  if (!vbox) return false
  try {
    return vbox.supports(capability)
  } catch {
    return false
  }
}

const caps = {
  net: available && supports('net'),
  crypto: available && !!vbox && !!vbox.crypto && supports('crypto'),
  player: available && (supports('player.overlay') || supports('player.embed')),
  embed: available && supports('player.embed'),
  download: available && supports('download'),
  storage: available && supports('storage'),
}

const resolver: Resolver | null =
  vbox && caps.net && caps.crypto ? createResolver(createVboxHttp(vbox)) : null
const appInfo = vbox ? vbox.app : null
const appName = appInfo && appInfo.name ? appInfo.name : '红果短剧解析'
const appVersion = appInfo && appInfo.version ? appInfo.version : '1.0.0'

function toast(message: string, type: VBoxToastType = 'info'): void {
  const host = vbox
  if (!host) return
  try {
    host.ui.toast(message, { type, duration: 2600 })
  } catch {
    // Toast failures must never break the page flow.
  }
}

/* ---------------- routing ---------------- */

function parseRoute(): Route {
  const raw =
    typeof location !== 'undefined'
      ? location.hash.replace(/^#\/?/, '').split('?')[0].toLowerCase()
      : ''
  return raw === 'history' ? 'history' : 'home'
}

const page = ref<Route>(parseRoute())

function goToHome(): void {
  if (typeof location !== 'undefined' && location.hash !== '#/home') {
    location.hash = '#/home'
  }
  page.value = 'home'
}

function onHashChange(): void {
  const next = parseRoute()
  if (next !== 'home') disposePlaybackSync()
  page.value = next
}

/* ---------------- storage / history ---------------- */

const state = reactive<StoredState>(emptyState())
const historyLoaded = ref(false)
let formTouched = false
let storageWarned = false
let persistChain: Promise<void> = Promise.resolve()

function persist(): Promise<void> {
  const host = vbox
  if (!host || !caps.storage) return Promise.resolve()
  const snapshot: StoredState = {
    version: 1,
    history: state.history.slice(0, MAX_HISTORY).map((item) => ({ ...item })),
    prefs: { ...state.prefs },
  }
  const run = persistChain.then(async () => {
    try {
      await host.storage.set(STORAGE_KEY, snapshot)
      storageWarned = false
    } catch (error) {
      if (storageWarned) return
      storageWarned = true
      const rawCode = (error as { code?: unknown } | null)?.code
      if (rawCode === 'E_STORAGE_QUOTA') {
        toast('历史记录保存失败：插件存储配额不足，请清空历史后重试。', 'warning')
      } else {
        toast(`历史记录保存失败：${formatHostError(error)}`, 'warning')
      }
    }
  })
  persistChain = run
  return run
}

async function loadState(): Promise<void> {
  const host = vbox
  if (!host || !caps.storage) {
    historyLoaded.value = true
    return
  }
  try {
    const raw = await host.storage.get<unknown>(STORAGE_KEY)
    const parsed = parseStoredState(raw)
    state.history = parsed.history
    state.prefs = parsed.prefs
    if (!formTouched && !resolving.value) {
      if (isCodecMode(parsed.prefs.codecMode)) form.codecMode = parsed.prefs.codecMode
      form.contentType = parsed.prefs.contentType
    }
  } catch (error) {
    toast(`读取历史记录失败：${formatHostError(error)}`, 'warning')
  } finally {
    historyLoaded.value = true
  }
}

async function addToHistory(item: HistoryItem): Promise<void> {
  state.history = upsertHistory(state.history, item)
  await persist()
}

async function removeFromHistory(item: HistoryItem): Promise<void> {
  state.history = removeHistoryEntry(state.history, item.vid)
  await persist()
  toast('已删除该条历史记录', 'info')
}

async function clearHistory(): Promise<void> {
  const host = vbox
  if (!host || !state.history.length) return
  try {
    const confirmed = await host.ui.confirm({
      title: '清空历史记录',
      message: `确定要删除全部 ${state.history.length} 条历史记录吗？此操作不可撤销。`,
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
    })
    if (!confirmed) return
  } catch (error) {
    toast(`无法打开确认框：${formatHostError(error)}`, 'warning')
    return
  }
  state.history = []
  await persist()
  toast('已清空历史记录', 'success')
}

/* ---------------- form / resolution ---------------- */

const form = reactive<QueryInput>({
  vid: '',
  codecMode: DEFAULT_PREFS.codecMode,
  contentType: DEFAULT_PREFS.contentType,
})
const formError = ref('')
const resolving = ref(false)
const results = ref<PlaybackOption[]>([])
const resolvedMeta = ref<ResolvedMeta | null>(null)
const resolveError = ref<ResolveErrorState | null>(null)
const lastAttempt = ref<QueryInput | null>(null)

const hasEncryptedOptions = computed(() => results.value.some((option) => !!option.Key))

function markFormTouched(): void {
  formTouched = true
}

function savePrefs(): void {
  const contentType = form.contentType.trim()
  state.prefs = {
    codecMode: form.codecMode,
    contentType: /^[0-9]{1,16}$/.test(contentType) ? contentType : state.prefs.contentType,
  }
  void persist()
}

function onModeChange(): void {
  formTouched = true
  savePrefs()
}

function onContentBlur(): void {
  formTouched = true
  savePrefs()
}

function fillExample(): void {
  form.vid = EXAMPLE_VID
  formError.value = ''
  formTouched = true
}

function validateQuery(input: QueryInput): string {
  if (!/^[0-9]{1,32}$/.test(input.vid)) return '视频 ID 只能包含数字（1–32 位）。'
  if (!isCodecMode(input.codecMode)) return '请选择有效的清晰度模式。'
  if (!/^[0-9]{1,16}$/.test(input.contentType)) return '内容类型只能包含数字（1–16 位）。'
  return ''
}

function submitForm(): void {
  if (resolving.value) return
  formError.value = ''
  const vid = form.vid.trim()
  const contentType = form.contentType.trim()
  const problem = validateQuery({ vid, codecMode: form.codecMode, contentType })
  if (problem) {
    formError.value = problem
    return
  }
  form.vid = vid
  form.contentType = contentType
  if (!caps.net || !caps.crypto || !resolver) {
    resolveError.value = {
      code: caps.net ? 'VBOX_CRYPTO_UNAVAILABLE' : 'E_NOT_SUPPORTED',
      stage: 'network',
      message: friendlyError(caps.net ? 'VBOX_CRYPTO_UNAVAILABLE' : 'E_NOT_SUPPORTED'),
    }
    return
  }
  state.prefs = { codecMode: form.codecMode, contentType }
  void persist()
  void resolveQuery({ vid, codecMode: form.codecMode, contentType })
}

async function resolveQuery(query: QueryInput): Promise<void> {
  const runner = resolver
  if (!runner || resolving.value) return
  resolving.value = true
  resolveError.value = null
  results.value = []
  resolvedMeta.value = null
  lastAttempt.value = { ...query }
  try {
    const result = await runner.resolve({
      vid: query.vid,
      codec_mode: query.codecMode,
      content_type: query.contentType,
    })
    if ('options' in result) {
      const at = Date.now()
      results.value = result.options
      resolvedMeta.value = { ...query, at }
      await addToHistory({
        vid: query.vid,
        contentType: query.contentType,
        codecMode: query.codecMode,
        at,
        count: result.options.length,
        summary: summarizeOptions(result.options),
      })
      toast(`解析成功：找到 ${result.options.length} 个清晰度`, 'success')
    } else {
      resolveError.value = {
        code: result.error_code,
        stage: result.error_stage,
        message: friendlyError(result.error_code),
      }
    }
  } catch (error) {
    resolveError.value = {
      code: 'UNEXPECTED_ERROR',
      stage: 'resolver_js',
      message: friendlyError('UNEXPECTED_ERROR'),
    }
    if (vbox) {
      try {
        const detail = (error as { code?: unknown; name?: unknown } | null) || {}
        vbox.log.error(
          'resolve failed unexpectedly',
          typeof detail.code === 'string' ? detail.code : String(detail.name || 'Error'),
        )
      } catch {
        // Logging must not break error display.
      }
    }
  } finally {
    resolving.value = false
  }
}

function retryLast(): void {
  if (!lastAttempt.value || resolving.value) return
  void resolveQuery({ ...lastAttempt.value })
}

function resolveAgain(): void {
  const meta = resolvedMeta.value
  if (!meta || resolving.value || !caps.net || !caps.crypto || !resolver) return
  void resolveQuery({ vid: meta.vid, codecMode: meta.codecMode, contentType: meta.contentType })
}

async function rerunFromHistory(item: HistoryItem): Promise<void> {
  if (resolving.value) return
  form.vid = item.vid
  form.codecMode = isCodecMode(item.codecMode) ? item.codecMode : DEFAULT_PREFS.codecMode
  form.contentType = item.contentType
  formTouched = true
  formError.value = ''
  goToHome()
  await nextTick()
  if (!caps.net || !caps.crypto || !resolver) {
    resolveError.value = {
      code: caps.net ? 'VBOX_CRYPTO_UNAVAILABLE' : 'E_NOT_SUPPORTED',
      stage: 'network',
      message: friendlyError(caps.net ? 'VBOX_CRYPTO_UNAVAILABLE' : 'E_NOT_SUPPORTED'),
    }
    return
  }
  void resolveQuery({ vid: form.vid, codecMode: form.codecMode, contentType: form.contentType })
}

/* ---------------- copy ---------------- */

async function copyText(text: string, label: string): Promise<void> {
  const host = vbox
  if (!host) return
  if (!text) {
    toast('没有可复制的内容', 'warning')
    return
  }
  try {
    await host.ui.copyText(text)
    toast(`已复制${label}`, 'success')
  } catch (error) {
    toast(`复制失败：${formatHostError(error)}`, 'error')
  }
}

function currentResultVid(): string {
  return resolvedMeta.value ? resolvedMeta.value.vid : form.vid
}

function copyUrl(option: PlaybackOption): void {
  void copyText(option.URL, '播放地址')
}

function copyKey(option: PlaybackOption): void {
  if (option.Key) void copyText(option.Key, '解密密钥')
}

function copyOption(option: PlaybackOption): void {
  void copyText(formatOptionText(currentResultVid(), option), '清晰度信息')
}

function copyAll(): void {
  const meta = resolvedMeta.value
  if (!meta || !results.value.length) return
  void copyText(formatAllOptions(meta.vid, results.value, meta), '全部解析结果')
}

/* ---------------- playback ---------------- */

const playSession = ref<PlaySession | null>(null)
const playerScreen = ref<HTMLElement | null>(null)
let activeHandle: VBoxPlaybackHandle | null = null
let handleOffs: Array<() => void> = []
let playToken = 0

function optionKey(option: PlaybackOption): string {
  return `${option.Quality}|${option.Codec}|${option.Width}x${option.Height}|${option.URL}`
}

function clearHandleListeners(): void {
  const offs = handleOffs
  handleOffs = []
  for (const off of offs) {
    try {
      off()
    } catch {
      // Listener was already detached.
    }
  }
}

function disposePlaybackSync(): void {
  const handle = activeHandle
  activeHandle = null
  clearHandleListeners()
  playToken += 1
  playSession.value = null
  if (handle) {
    try {
      void Promise.resolve(handle.stop()).catch(() => undefined)
    } catch {
      // Handle already released by the host.
    }
  }
}

async function stopPlayback(): Promise<void> {
  const handle = activeHandle
  activeHandle = null
  clearHandleListeners()
  playToken += 1
  playSession.value = null
  if (handle) {
    try {
      await handle.stop()
    } catch {
      // Ignore stop failures during teardown.
    }
  }
}

async function playOption(option: PlaybackOption): Promise<void> {
  const host = vbox
  if (!host) return
  if (!caps.player) {
    toast('当前 VBox 不支持播放器能力，无法播放。', 'warning')
    return
  }
  if (!/^https:\/\//i.test(option.URL)) {
    toast('播放地址无效，无法播放。', 'error')
    return
  }
  const vid = currentResultVid()
  await stopPlayback()
  const token = ++playToken
  const embed = caps.embed
  playSession.value = {
    key: optionKey(option),
    option,
    vid,
    embedded: embed,
    state: 'opening',
    muted: false,
  }
  if (embed) {
    await nextTick()
    if (token !== playToken) return
  }
  const source: VBoxPlaySource = { url: option.URL, title: buildTitle(vid, option) }
  if (option.Key) source.decryptKey = option.Key
  const screen = embed ? playerScreen.value : null
  const useEmbed = !!(embed && screen)
  if (embed && !screen && playSession.value) {
    playSession.value = { ...playSession.value, embedded: false }
  }
  try {
    let handle: VBoxPlaybackHandle
    try {
      handle =
        useEmbed && screen
          ? await host.player.play(source, { element: screen })
          : await host.player.play(source)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (useEmbed && (code === 'E_NOT_SUPPORTED' || code === 'E_INVALID_ARGUMENT')) {
        if (token !== playToken) return
        if (playSession.value) playSession.value = { ...playSession.value, embedded: false }
        toast('当前 VBox 页面内嵌播放不可用，已切换为覆盖层播放。', 'warning')
        handle = await host.player.play(source)
      } else {
        throw error
      }
    }
    if (token !== playToken) {
      try {
        await handle.stop()
      } catch {
        // Ignore stale handle teardown errors.
      }
      return
    }
    activeHandle = handle
    handleOffs.push(
      handle.on('state', (nextState: VBoxPlaybackState) => {
        if (token !== playToken || !playSession.value) return
        playSession.value = { ...playSession.value, state: nextState }
      }),
      handle.on('ended', () => {
        if (token !== playToken || !playSession.value) return
        playSession.value = { ...playSession.value, state: 'ended' }
      }),
      handle.on('error', (error: VBoxError) => {
        if (token !== playToken) return
        if (playSession.value) playSession.value = { ...playSession.value, state: 'error' }
        toast(`播放失败：${formatHostError(error)}`, 'error')
      }),
    )
    if (playSession.value && handle.state) {
      playSession.value = { ...playSession.value, state: handle.state }
    }
  } catch (error) {
    if (token !== playToken) return
    activeHandle = null
    clearHandleListeners()
    playSession.value = null
    toast(`播放失败：${formatHostError(error)}`, 'error')
  }
}

async function togglePlayback(): Promise<void> {
  const handle = activeHandle
  if (!handle) return
  try {
    await handle.toggle()
  } catch (error) {
    toast(`播放控制失败：${formatHostError(error)}`, 'error')
  }
}

async function toggleMute(): Promise<void> {
  const handle = activeHandle
  if (!handle || !playSession.value) return
  const next = !playSession.value.muted
  try {
    await handle.setMuted(next)
    if (playSession.value) playSession.value = { ...playSession.value, muted: next }
  } catch (error) {
    toast(`静音切换失败：${formatHostError(error)}`, 'error')
  }
}

async function stopPlaybackClick(): Promise<void> {
  await stopPlayback()
}

function playbackStateLabel(value: VBoxPlaybackState): string {
  const labels: Record<VBoxPlaybackState, string> = {
    idle: '空闲',
    opening: '打开中',
    playing: '播放中',
    paused: '已暂停',
    ended: '已结束',
    error: '播放出错',
  }
  return labels[value] || value
}

/* ---------------- downloads ---------------- */

const downloadTasks = ref<VBoxDownloadTask[]>([])
let offDownload: (() => void) | null = null
let downloadWarned = false

function applyDownloadTask(task: VBoxDownloadTask): void {
  const list = downloadTasks.value.slice()
  const index = list.findIndex((item) => item.id === task.id)
  if (index >= 0) list[index] = task
  else list.unshift(task)
  downloadTasks.value = list.slice(0, 20)
}

async function refreshDownloads(): Promise<void> {
  const host = vbox
  if (!host || !caps.download) return
  try {
    const tasks = await host.download.list()
    downloadTasks.value = tasks.slice(0, 20)
    downloadWarned = false
  } catch (error) {
    if (downloadWarned) return
    downloadWarned = true
    toast(`读取下载任务失败：${formatHostError(error)}`, 'warning')
  }
}

function subscribeDownloads(): void {
  const host = vbox
  if (!host || !caps.download) return
  try {
    offDownload = host.download.onChange((task) => {
      applyDownloadTask(task)
    })
  } catch (error) {
    offDownload = null
    if (!downloadWarned) {
      downloadWarned = true
      toast(`订阅下载任务失败：${formatHostError(error)}`, 'warning')
    }
  }
}

async function downloadOption(option: PlaybackOption): Promise<void> {
  const host = vbox
  if (!host) return
  if (!caps.download) {
    toast('当前 VBox 不支持下载能力，无法创建下载任务。', 'warning')
    return
  }
  const title = buildTitle(currentResultVid(), option)
  try {
    const tasks = await host.download.list()
    downloadTasks.value = tasks.slice(0, 20)
    downloadWarned = false
    const existing = tasks.find(
      (task) => task.url === option.URL && task.status !== 'failed' && task.status !== 'cancelled',
    )
    if (existing) {
      toast('该清晰度已在下载队列中。', 'info')
      return
    }
    const task = await host.download.create({
      url: option.URL,
      title,
      decryptKey: option.Key || undefined,
    })
    applyDownloadTask(task)
    toast('已加入 VBox 下载队列', 'success')
  } catch (error) {
    toast(`创建下载失败：${formatHostError(error)}`, 'error')
  }
}

async function downloadAction(
  action: 'pause' | 'resume' | 'cancel' | 'retry',
  task: VBoxDownloadTask,
): Promise<void> {
  const host = vbox
  if (!host) return
  try {
    if (action === 'pause') await host.download.pause(task.id)
    else if (action === 'resume') await host.download.resume(task.id)
    else if (action === 'cancel') await host.download.cancel(task.id)
    else await host.download.retry(task.id)
    void refreshDownloads()
  } catch (error) {
    toast(`下载操作失败：${formatHostError(error)}`, 'error')
  }
}

function taskPercent(task: VBoxDownloadTask): number {
  const percent = task.progress ? task.progress.percent : null
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 0
  return Math.max(0, Math.min(100, Math.round(percent)))
}

function taskStatusText(task: VBoxDownloadTask): string {
  const labels: Record<VBoxDownloadStatus, string> = {
    queued: '排队中',
    downloading: '下载中',
    paused: '已暂停',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  }
  const label = labels[task.status] || task.status
  if (task.status === 'downloading') return `${label} ${taskPercent(task)}%`
  if (task.status === 'failed' && task.error) return `${label}：${task.error}`
  return label
}

/* ---------------- lifecycle ---------------- */

function cleanup(): void {
  disposePlaybackSync()
  if (offDownload) {
    try {
      offDownload()
    } catch {
      // Listener was already detached.
    }
    offDownload = null
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('hashchange', onHashChange)
    window.removeEventListener('pagehide', cleanup)
    window.removeEventListener('beforeunload', cleanup)
  }
}

onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('pagehide', cleanup)
  window.addEventListener('beforeunload', cleanup)
  void loadState()
  if (caps.download) {
    subscribeDownloads()
    void refreshDownloads()
  }
})

onBeforeUnmount(() => {
  cleanup()
})
</script>

<template>
  <main class="app-shell">
    <section v-if="!available" class="card empty-card" role="alert">
      <h1 class="page-title">未检测到 VBox 宿主</h1>
      <p class="body-text">
        请在 VBox 中安装并打开此插件。插件依赖宿主注入的 <code class="mono">window.vbox</code>
        接口，不会直接访问网络或浏览器存储。
      </p>
    </section>

    <template v-else>
      <header class="hero">
        <div class="hero-main">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 8.5h16v10a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-10Z" />
              <path d="M4 8.5 5.2 5.5A1.2 1.2 0 0 1 6.4 4.7l12.3 1.6a1.2 1.2 0 0 1 1 1.4l-.4 1.8" />
              <path d="m8 4 2.6 4.3M13 5l2.6 3.6" />
            </svg>
          </div>
          <div>
            <h1 class="page-title">{{ appName }}</h1>
            <p class="meta">红果短剧视频解析工作台 · v{{ appVersion }}</p>
          </div>
        </div>
        <nav class="tabs" aria-label="页面导航">
          <a class="tab" :class="{ 'is-active': page === 'home' }" href="#/home" :aria-current="page === 'home' ? 'page' : undefined">解析</a>
          <a class="tab" :class="{ 'is-active': page === 'history' }" href="#/history" :aria-current="page === 'history' ? 'page' : undefined">
            历史
            <span v-if="state.history.length" class="tab-count">{{ state.history.length }}</span>
          </a>
        </nav>
      </header>

      <p v-if="!caps.net" class="card warn-banner" role="alert">
        当前 VBox 宿主未提供网络能力（net），无法发起解析请求。请检查插件权限或升级 VBox。
      </p>
      <p v-if="available && !caps.crypto" class="card warn-banner" role="alert">
        当前 VBox 宿主未提供 SDK 同步加密原语（crypto），无法完成解析签名请求；请升级 VBox 后重试。
      </p>

      <!-- 解析页 -->
      <div v-if="page === 'home'" class="stack">
        <section class="card form-card">
          <form class="form-body" :aria-busy="resolving" novalidate @submit.prevent="submitForm">
            <div class="form-grid">
              <div class="field field-wide">
                <div class="label-row">
                  <label for="hg-vid">视频 ID</label>
                  <button class="link-btn" type="button" @click="fillExample">填入示例 ID</button>
                </div>
                <input
                  id="hg-vid"
                  v-model="form.vid"
                  class="input"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="32"
                  placeholder="请输入纯数字视频 ID，例如 7698308076092279832"
                  @input="markFormTouched"
                />
              </div>
              <div class="field">
                <label for="hg-mode">清晰度模式</label>
                <select id="hg-mode" v-model="form.codecMode" class="select" @change="onModeChange">
                  <option value="default">默认（推荐）</option>
                  <option value="auto">自动</option>
                  <option value="software">软解兼容（H.264）</option>
                </select>
              </div>
              <div class="field">
                <label for="hg-type">内容类型</label>
                <input
                  id="hg-type"
                  v-model="form.contentType"
                  class="input"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="16"
                  placeholder="1004"
                  @input="markFormTouched"
                  @blur="onContentBlur"
                />
              </div>
            </div>
            <p class="field-hint">内容类型通常保持 1004 即可；视频 ID 来自分享链接中的 video_id 参数。</p>
            <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
            <div class="form-actions">
              <button class="btn btn-primary" type="submit" :disabled="resolving || !caps.net || !caps.crypto">
                <span v-if="resolving" class="spinner spinner-sm" aria-hidden="true"></span>
                {{ resolving ? '解析中…' : '解析' }}
              </button>
              <span class="meta">默认/自动模式会返回接口提供的全部清晰度；软解模式仅保留 H.264 编码。</span>
            </div>
          </form>
        </section>

        <section v-if="resolving" class="card loading-card" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <div>
            <strong>正在解析…</strong>
            <p class="meta">正在尝试多个播放接口，最长可能需要约 30 秒。</p>
          </div>
        </section>

        <section v-else-if="resolveError" class="card error-card" role="alert">
          <div class="section-head">
            <div class="row">
              <h2 class="section-title">解析失败</h2>
              <span class="badge badge-danger">{{ resolveError.code }}</span>
            </div>
            <button class="btn" type="button" :disabled="resolving || !caps.net || !caps.crypto" @click="retryLast">重试</button>
          </div>
          <p class="body-text">{{ resolveError.message }}</p>
          <p class="meta">
            错误码：<span class="mono">{{ resolveError.code }}</span> · 阶段：{{ stageLabel(resolveError.stage) }}（<span class="mono">{{ resolveError.stage }}</span>）
          </p>
          <p class="hint">
            可以稍后重试、确认视频 ID 是否为纯数字，或切换「清晰度模式」后再试。若持续失败，可能是站点接口或风控策略发生变化。
          </p>
        </section>

        <template v-else-if="results.length && resolvedMeta">
          <section class="result-head" aria-live="polite">
            <div class="section-head">
              <div>
                <h2 class="section-title">解析结果</h2>
                <p class="meta">
                  视频 ID <span class="mono">{{ resolvedMeta.vid }}</span> · {{ modeLabel(resolvedMeta.codecMode) }} · 类型
                  {{ resolvedMeta.contentType }} · {{ formatTime(resolvedMeta.at) }}
                </p>
              </div>
              <div class="row">
                <span class="badge badge-accent">{{ results.length }} 个清晰度</span>
                <button class="btn" type="button" @click="copyAll">复制全部</button>
                <button class="btn" type="button" :disabled="resolving || !caps.net || !caps.crypto" @click="resolveAgain">重新解析</button>
              </div>
            </div>
          </section>

          <p v-if="!caps.player" class="card warn-banner" role="status">当前 VBox 宿主未提供播放器能力，播放按钮已禁用。</p>
          <p v-if="!caps.download" class="card warn-banner" role="status">当前 VBox 宿主未提供下载能力，下载按钮已禁用。</p>

          <section v-if="playSession" class="card player-panel" :class="{ 'is-embedding': playSession.embedded }" aria-label="播放器">
            <div class="section-head">
              <div>
                <h2 class="section-title">
                  {{ qualityLabel(playSession.option) }} · {{ codecLabel(playSession.option.Codec) }}
                </h2>
                <p class="meta">
                  视频 ID <span class="mono">{{ playSession.vid }}</span> ·
                  {{ playSession.embedded ? '页面内嵌播放（player.embed）' : 'VBox 覆盖层播放' }} ·
                  {{ playbackStateLabel(playSession.state) }}
                </p>
              </div>
              <div class="row">
                <button class="btn btn-primary" type="button" @click="togglePlayback">
                  {{ playSession.state === 'playing' ? '暂停' : '播放' }}
                </button>
                <button class="btn" type="button" @click="toggleMute">{{ playSession.muted ? '取消静音' : '静音' }}</button>
                <button class="btn" type="button" @click="stopPlaybackClick">停止播放</button>
              </div>
            </div>
            <div v-if="playSession.embedded" class="player-stage">
              <div ref="playerScreen" class="player-screen" aria-hidden="true"></div>
            </div>
            <div v-else class="player-overlay-note">
              当前 VBox 不支持页面内嵌播放（player.embed），已使用全屏播放覆盖层；可在宿主覆盖层或上方按钮控制播放。
            </div>
            <p v-if="playSession.embedded" class="hint">
              原生 mpv 画面绘制在透明矩形区域；离开页面或停止播放时释放句柄。VBox 同一时间仅支持一路原生播放，切换清晰度会先停止当前播放。
            </p>
          </section>

          <p v-if="hasEncryptedOptions" class="card info-banner">
            「加密」表示该清晰度为 CENC 加密 MP4，并附带解密密钥（Key）。播放与下载时会把密钥作为 decryptKey 传给 VBox 宿主，由宿主解密后播放或保存为普通 MP4；若宿主返回解密失败，请切换其他清晰度或复制播放地址与密钥后离线处理。</p>

          <section class="options" aria-label="清晰度列表">
            <article
              v-for="(option, index) in results"
              :key="optionKey(option) + '#' + index"
              class="card option-card"
              :class="{ 'is-active': playSession ? playSession.key === optionKey(option) : false }"
            >
              <div class="option-head">
                <div class="row">
                  <span class="badge badge-accent">{{ qualityLabel(option) }}</span>
                  <span class="badge">{{ codecLabel(option.Codec) }}</span>
                  <span v-if="option.Key" class="badge badge-warn">加密 · 含密钥</span>
                </div>
                <span class="meta">{{ formatResolution(option) }} · {{ formatDuration(option.Duration) }}</span>
              </div>
              <div class="field-block">
                <span class="field-label">播放地址</span>
                <code class="mono break">{{ option.URL }}</code>
              </div>
              <div v-if="option.Key" class="field-block">
                <span class="field-label">解密密钥（Key）</span>
                <code class="mono break">{{ option.Key }}</code>
              </div>
              <div class="option-actions">
                <button
                  class="btn btn-primary"
                  type="button"
                  :disabled="!caps.player"
                  :title="!caps.player ? '当前宿主不支持播放器能力' : undefined"
                  @click="playOption(option)"
                >
                  播放
                </button>
                <button
                  class="btn"
                  type="button"
                  :disabled="!caps.download"
                  :title="!caps.download ? '当前宿主不支持下载能力' : undefined"
                  @click="downloadOption(option)"
                >
                  下载
                </button>
                <button class="btn" type="button" @click="copyUrl(option)">复制地址</button>
                <button v-if="option.Key" class="btn" type="button" @click="copyKey(option)">复制密钥</button>
                <button class="btn" type="button" @click="copyOption(option)">复制信息</button>
              </div>
            </article>
          </section>
        </template>

        <section v-else class="card intro-card">
          <h2 class="section-title">解析红果短剧视频</h2>
          <p class="body-text">输入视频 ID，解析可用的清晰度、编码、播放地址与解密密钥。</p>
          <ul class="tips">
            <li>视频 ID 为纯数字，通常来自分享链接中的 <code class="mono">video_id</code> 参数。</li>
            <li>解析结果中的地址可能有时效，请及时播放或加入下载队列；历史记录不保存地址与密钥。</li>
            <li>匿名设备标识仅保存在内存中用于本次会话；不需要登录，也不会读写 Cookie。</li>
          </ul>
        </section>

        <section v-if="downloadTasks.length" class="card" aria-label="下载任务">
          <div class="section-head">
            <div>
              <h2 class="section-title">下载任务</h2>
              <p class="meta">由 VBox 全局下载队列管理，关闭页面后仍会继续。</p>
            </div>
          </div>
          <ul class="task-list">
            <li v-for="task in downloadTasks" :key="task.id" class="task-item">
              <div class="task-info">
                <div class="task-title">{{ task.title }}</div>
                <div class="meta">{{ taskStatusText(task) }}</div>
                <div
                  class="progress-track"
                  role="progressbar"
                  aria-label="下载进度"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="taskPercent(task)"
                >
                  <div class="progress-fill" :style="{ width: taskPercent(task) + '%' }"></div>
                </div>
              </div>
              <div class="row">
                <button v-if="task.status === 'downloading'" class="btn btn-sm" type="button" @click="downloadAction('pause', task)">暂停</button>
                <button v-if="task.status === 'paused'" class="btn btn-sm" type="button" @click="downloadAction('resume', task)">继续</button>
                <button
                  v-if="task.status === 'downloading' || task.status === 'queued' || task.status === 'paused'"
                  class="btn btn-sm"
                  type="button"
                  @click="downloadAction('cancel', task)"
                >
                  取消
                </button>
                <button
                  v-if="task.status === 'failed' || task.status === 'cancelled'"
                  class="btn btn-sm"
                  type="button"
                  @click="downloadAction('retry', task)"
                >
                  重试
                </button>
              </div>
            </li>
          </ul>
        </section>

        <section class="card notes-card">
          <h2 class="section-title">说明与限制</h2>
          <ul class="tips">
            <li>本插件通过 VBox 网络能力调用红果短剧客户端接口完成匿名解析，不需要登录，也不读取或写入 Cookie。</li>
            <li>接口地址、签名与设备注册流程可能随客户端更新而变化；遇到失败可稍后重试。</li>
            <li>解析出的媒体地址由第三方 CDN 提供并可能带有时效；插件不托管任何视频内容，也不持久化地址与密钥。</li>
            <li>请仅用于学习与个人合法用途，遵守站点服务条款与版权要求。</li>
          </ul>
        </section>
      </div>

      <!-- 历史页 -->
      <div v-else class="stack">
        <div class="section-head">
          <div>
            <h2 class="section-title">解析历史</h2>
            <p class="meta">仅保存视频 ID、模式与清晰度摘要，不保存播放地址或密钥（最多 {{ MAX_HISTORY }} 条）。</p>
          </div>
          <button class="btn" type="button" :disabled="!state.history.length" @click="clearHistory">清空历史</button>
        </div>
        <p v-if="!caps.storage" class="card warn-banner" role="status">
          当前 VBox 不支持存储能力（storage），历史记录仅在本次页面打开期间保留。
        </p>
        <p v-if="!historyLoaded" class="card empty-card" role="status">正在读取历史记录…</p>
        <p v-else-if="!state.history.length" class="card empty-card">
          还没有解析记录。回到「解析」页输入视频 ID 开始解析。
        </p>
        <ul v-else class="history-list">
          <li v-for="item in state.history" :key="item.vid" class="card history-item">
            <div class="history-main">
              <div class="row">
                <span class="mono history-vid">{{ item.vid }}</span>
                <span class="badge">{{ modeLabel(item.codecMode) }}</span>
                <span class="badge">类型 {{ item.contentType }}</span>
              </div>
              <p class="meta">
                {{ formatTime(item.at) }} · {{ item.count }} 个清晰度<span v-if="item.summary"> · {{ item.summary }}</span>
              </p>
            </div>
            <div class="row">
              <button class="btn btn-primary btn-sm" type="button" :disabled="resolving || !caps.net || !caps.crypto" @click="rerunFromHistory(item)">
                重新解析
              </button>
              <button class="btn btn-sm" type="button" @click="removeFromHistory(item)">删除</button>
            </div>
          </li>
        </ul>
      </div>

      <footer class="foot-meta">
        <span>{{ appName }} v{{ appVersion }}</span>
        <span v-if="appInfo">SDK {{ appInfo.sdkVersion }} · VBox {{ appInfo.hostVersion || '未知' }}</span>
        <span v-if="appInfo && appInfo.isDev">开发模式</span>
      </footer>
    </template>
  </main>
</template>
