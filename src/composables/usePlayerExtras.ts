// 播放器附加能力：弹幕偏好、画质插件、字幕轨、保存本集。
// 循环/片头片尾在 usePlaybackMarkers；「结束/片尾后做什么」在 services/playback-flow。
import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  danmakuFetch,
  formatError,
  isTauri,
  playerAddSubtitle,
  playerPickSubtitle,
  playerPrefs,
  playerSaveCurrent,
  playerSavePause,
  playerSaveResume,
  playerSetAudioTrack,
  playerSetEnhance,
  playerSetSubtitleTrack,
  pluginOverview,
  pluginSetEnabled,
  pluginSetPreset,
} from '@/api'
import type { DanmakuOverlayItem, DownloadFileInfo, PlayerState, PluginInfo } from '@/types'

type Notify = (text: string, level?: 'success' | 'info' | 'warning' | 'error') => unknown

const PREF_DANMAKU = 'vbox.player.danmaku'
const BUNDLED_PLUGIN_ID = 'vbox.anime4k'
const ENHANCE_PRESETS = ['lite', 'standard', 'strong']

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    return raw === '1'
  } catch {
    return fallback
  }
}

function writeBoolPref(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0')
  } catch {
    // localStorage 不可用（隐私模式等）：仅内存态
  }
}

export function usePlayerExtras(options: {
  playerState: Readonly<Ref<PlayerState>>
  ui: { notify: Notify }
  downloads: { refresh: () => unknown }
  title: ComputedRef<string>
  seriesName: ComputedRef<string>
  episodeLabel: ComputedRef<string>
  cover: ComputedRef<string | null>
  saveInfo: ComputedRef<DownloadFileInfo | null>
  setRate: (rate: number) => Promise<void>
}) {
  const { playerState, ui, downloads, title, seriesName } = options

  /* ---------------- 本地偏好 ---------------- */

  const danmaku = ref(readBoolPref(PREF_DANMAKU, false))
  /** 画质增强档位（Anime4K 超分）：持久化在 player.json，由后端在 player_open 时应用 */
  const enhance = ref('off')

  watch(danmaku, (value) => writeBoolPref(PREF_DANMAKU, value))

  /* ---------------- 画质增强 / 插件 ---------------- */

  /** 读取播放器页面「画质」开关的当前档位（内置插件状态为事实来源；插件未加载时回退 player.json） */
  let enhanceFromPlugins = false
  async function loadEnhance() {
    try {
      const prefs = await playerPrefs()
      if (!enhanceFromPlugins) enhance.value = prefs.enhance || 'off'
    } catch {
      if (!enhanceFromPlugins) enhance.value = 'off'
    }
  }

  async function onEnhance(mode: string) {
    const previous = enhance.value
    enhance.value = mode
    try {
      enhance.value = await playerSetEnhance(mode)
      void loadPlugins()
      if (mode !== 'off') ui.notify('画质增强已切换（GPU 较弱时可能掉帧）', 'info')
    } catch (e) {
      enhance.value = previous
      ui.notify(`画质增强切换失败：${formatError(e)}`, 'error')
    }
  }

  const pluginItems = ref<PluginInfo[]>([])

  /** 内置 Anime4K 已变成普通插件：四档「画质」由它的启用状态 + 预设反推。 */
  function syncEnhanceFromPlugins() {
    const bundled = pluginItems.value.find((plugin) => plugin.id === BUNDLED_PLUGIN_ID)
    if (!bundled) return
    enhanceFromPlugins = true
    const preset = bundled.preset || 'standard'
    enhance.value = bundled.enabled && ENHANCE_PRESETS.includes(preset) ? preset : 'off'
  }

  async function loadPlugins() {
    try {
      const overview = await pluginOverview()
      // 安全模式下后端不加载插件，浮层也不展示，避免误导为「已生效」
      pluginItems.value = overview.disabled ? [] : overview.plugins
      if (!overview.disabled) syncEnhanceFromPlugins()
    } catch {
      pluginItems.value = []
    }
  }

  function pluginPurposeOf(plugin: PluginInfo): string {
    const entries = [...plugin.shaders, ...plugin.videoFilters, ...plugin.audioFilters]
    return entries.find((entry) => entry.category)?.category || ''
  }

  /** 控制栏启用超分/HDR 时保持单选，设置页本身不负责排斥 */
  async function disableExclusivePeers(id: string): Promise<void> {
    const target = pluginItems.value.find((plugin) => plugin.id === id)
    const category = target ? pluginPurposeOf(target) : ''
    if (category !== 'upscale' && category !== 'hdr') return
    const peers = pluginItems.value.filter(
      (plugin) => plugin.id !== id && plugin.enabled && pluginPurposeOf(plugin) === category,
    )
    for (const peer of peers) {
      await pluginSetEnabled(peer.id, false).catch(() => {})
    }
  }

  async function onSelectPluginPreset(id: string, preset: string) {
    try {
      const plugin = pluginItems.value.find((item) => item.id === id)
      const name = plugin?.name || id
      // 二级菜单里的「关闭」：停用插件，而不是把预设写成空值。
      if (!preset) {
        if (plugin?.enabled) await pluginSetEnabled(id, false)
        await loadPlugins()
        ui.notify(`${name} 已关闭`, 'info')
        return
      }
      await disableExclusivePeers(id)
      await pluginSetPreset(id, preset)
      if (!plugin?.enabled) await pluginSetEnabled(id, true)
      await loadPlugins()
      const label = plugin?.shaders.find((shader) => shader.id === preset)?.name || preset
      ui.notify(`${name} 已切换为「${label}」`, 'info')
    } catch (e) {
      ui.notify(`插件预设切换失败：${formatError(e)}`, 'error')
    }
  }

  async function onTogglePlugin(id: string, enabled: boolean) {
    try {
      if (enabled) await disableExclusivePeers(id)
      const overview = await pluginSetEnabled(id, enabled)
      pluginItems.value = overview.disabled ? [] : overview.plugins
      if (!overview.disabled) syncEnhanceFromPlugins()
      ui.notify(enabled ? '插件已启用' : '插件已停用', 'info')
    } catch (e) {
      ui.notify(`插件切换失败：${formatError(e)}`, 'error')
    }
  }

  /* ---------------- 弹幕（B 站 → danmaku 库叠加层） ---------------- */

  /** 已加载弹幕对应的去重键（剧名优先；不能用播放地址，HLS 代理地址每次会话都变） */
  let danmakuLoadedFor = ''
  const danmakuItems = ref<DanmakuOverlayItem[]>([])
  const danmakuEpoch = ref(0)

  function danmakuKey(): string {
    const name = seriesName.value.trim() || title.value.trim()
    return name ? `title:${name}` : `url:${playerState.value.url}`
  }

  function rawDanmakuColor(color: number): string | undefined {
    if (!Number.isFinite(color) || color <= 0) return undefined
    return `#${(Math.floor(color) & 0xffffff).toString(16).padStart(6, '0')}`
  }

  function toOverlayDanmaku(raw: Awaited<ReturnType<typeof danmakuFetch>>): DanmakuOverlayItem[] {
    if (!raw?.length) return []
    return raw
      .filter((item) => item.text && Number.isFinite(item.timeMs))
      .map((item, index) => ({
        id: `bili:${index}:${Math.floor(item.timeMs)}`,
        timeMs: Math.max(0, Math.floor(item.timeMs)),
        text: item.text,
        mode: item.mode === 4 ? 'bottom' : item.mode === 5 ? 'top' : 'rtl',
        color: rawDanmakuColor(item.color),
      }))
  }

  /** 若弹幕开关为开，则为当前播放内容拉取弹幕并送入宿主弹幕叠加层 */
  async function loadDanmakuForCurrent() {
    if (!danmaku.value || !isTauri) return
    const url = playerState.value.url
    if (!url) return
    const key = danmakuKey()
    if (danmakuLoadedFor === key) return
    try {
      const raw = await danmakuFetch(url, seriesName.value.trim() || title.value.trim())
      // 无论成功/未找到都记下键：避免同一部片每次切窗口重复请求、重复弹提示。
      danmakuLoadedFor = key
      danmakuItems.value = toOverlayDanmaku(raw)
      danmakuEpoch.value += 1
    } catch (e) {
      // 失败同样记为已处理：后端有负缓存（10 分钟），切窗口不会立刻重试。
      danmakuLoadedFor = key
      danmakuItems.value = []
      danmakuEpoch.value += 1
      console.warn('[VBox] 弹幕加载失败：', e)
      ui.notify(`弹幕加载失败：${formatError(e)}`, 'error')
    }
  }

  function toggleDanmaku() {
    danmaku.value = !danmaku.value
    if (danmaku.value) void loadDanmakuForCurrent()
  }

    /* ---------------- 字幕 / 音轨 ---------------- */

  const subtitleTracks = computed(() => playerState.value.subtitleTracks ?? [])
  const audioTracks = computed(() => playerState.value.audioTracks ?? [])

  const activeSubtitle = computed(() =>
    playerState.value.activeSubtitleId === 'no' ? '' : playerState.value.activeSubtitleId,
  )
  const activeAudio = computed(() =>
    playerState.value.activeAudioId === 'no' ? '' : playerState.value.activeAudioId,
  )

  /** 顶部信息条展示的当前音轨文案（名称 + 编码，关闭时显示「静音」） */
  const activeAudioLabel = computed(() => {
    if (playerState.value.activeAudioId === 'no') return '静音'
    const track = audioTracks.value.find((t) => t.id === playerState.value.activeAudioId)
    if (!track) return ''
    return [track.label, track.codec?.toUpperCase()].filter(Boolean).join(' ')
  })

  async function onSelectSubtitle(id: string) {
    try {
      await playerSetSubtitleTrack(id || 'no')
    } catch (e) {
      console.warn('[VBox] 切换字幕轨失败：', e)
    }
  }

  async function onSelectAudio(id: string) {
    try {
      await playerSetAudioTrack(id || 'no')
    } catch (e) {
      console.warn('[VBox] 切换音轨失败：', e)
    }
  }

  /**
   * 加载本地外挂字幕：原生文件对话框选文件 → 后端 mpv `sub-add`（自动选中）。
   * 新轨由 `player-state` 事件带回 `subtitleTracks`，这里不手工维护轨道列表。
   */
  async function onLoadSubtitle() {
    if (!isTauri) {
      ui.notify('浏览器预览无法加载本地字幕（需桌面端）', 'info')
      return
    }
    try {
      const path = await playerPickSubtitle()
      if (!path) return
      await playerAddSubtitle(path)
      ui.notify('字幕已加载', 'success')
    } catch (e) {
      ui.notify(`字幕加载失败：${formatError(e)}`, 'error')
    }
  }

  /* ---------------- 在线字幕搜索 ---------------- */

  const subtitleDialogOpen = ref(false)
  const onlineSubtitleQuery = computed(() => seriesName.value.trim() || title.value.trim())

  function onSearchOnlineSubtitle() {
    subtitleDialogOpen.value = true
  }

  async function onOnlineSubtitleLoaded(path: string) {
    try {
      await playerAddSubtitle(path)
      ui.notify('在线字幕已加载', 'success')
    } catch (e) {
      ui.notify(`字幕加载失败：${formatError(e)}`, 'error')
    }
  }

  /* ---------------- 保存本集（HLS 边看边存） ---------------- */

  const canSaveEpisode = computed(() => /^https?:\/\//i.test(playerState.value.url))
  type SaveState = 'idle' | 'saving' | 'paused' | 'done'
  const saveState = ref<SaveState>('idle')

  watch(
    () => playerState.value.url,
    () => {
      if (saveState.value === 'done') saveState.value = 'idle'
    },
  )

  // 切集 / 重新打开：只有「剧名」变化才重新拉弹幕；
  // 播放地址在 HLS 下是每次都变的本地代理地址，不能作为触发条件。
  watch(
    () => danmakuKey(),
    (key) => {
      if (!key || danmakuLoadedFor === key) return
      danmakuItems.value = []
      danmakuEpoch.value += 1
      void loadDanmakuForCurrent()
    },
  )

  async function onSaveEpisode() {
    if (saveState.value === 'saving') {
      if (await playerSavePause()) {
        saveState.value = 'paused'
        ui.notify('已暂停保存，点击继续', 'info')
      }
      return
    }
    if (saveState.value === 'paused') {
      if (await playerSaveResume()) {
        saveState.value = 'saving'
        ui.notify('继续保存…', 'info')
      }
      return
    }
    const name = seriesName.value.trim() || title.value.trim() || 'HLS 缓存'
    const episode = options.episodeLabel.value.trim()
    // 详情页会传完整信息（站点 / 线路 / vodId / 集序号）；其他页面回退到占位站点/线路
    const info: DownloadFileInfo = options.saveInfo.value ?? {
      siteKey: '',
      siteName: '',
      line: '',
      vodId: '',
      epIndex: 0,
      name,
      epTitle: episode,
      cover: options.cover.value ?? undefined,
    }
    saveState.value = 'saving'
    ui.notify('开始保存（缺失分片会自动补下，可点击暂停）…', 'info')
    try {
      const path = await playerSaveCurrent(info)
      saveState.value = 'done'
      ui.notify(`已保存：${path}`, 'success')
      // 保存结果会登记为一条已完成下载记录，刷新下载列表方便用户直接去下载页播放
      void downloads.refresh()
    } catch (e) {
      saveState.value = 'idle'
      ui.notify(`保存失败：${formatError(e)}`, 'error')
    }
  }

  /** 倍速切换（PlayerControls 弹出层） */
  function onRate(value: number) {
    void options.setRate(value)
  }

  const onPluginsChanged = () => {
    void loadPlugins()
  }

  onMounted(() => {
    window.addEventListener('vbox:plugins-changed', onPluginsChanged)
    window.addEventListener('focus', onPluginsChanged)
    void loadEnhance()
    void loadPlugins()
  })

  onBeforeUnmount(() => {
    window.removeEventListener('vbox:plugins-changed', onPluginsChanged)
    window.removeEventListener('focus', onPluginsChanged)
  })

  return {
    danmaku,
    danmakuItems,
    danmakuEpoch,
    enhance,
    pluginItems,
    subtitleTracks,
    audioTracks,
    activeSubtitle,
    activeAudio,
    activeAudioLabel,
    canSaveEpisode,
    saveState,
    subtitleDialogOpen,
    onlineSubtitleQuery,
    loadEnhance,
    loadPlugins,
    onEnhance,
    onTogglePlugin,
    onSelectPluginPreset,
    loadDanmakuForCurrent,
    toggleDanmaku,
    onSelectSubtitle,
    onSelectAudio,
    onLoadSubtitle,
    onSearchOnlineSubtitle,
    onOnlineSubtitleLoaded,
    onSaveEpisode,
    onRate,
  }
}
