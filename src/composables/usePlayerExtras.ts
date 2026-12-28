// 播放器附加能力：弹幕偏好、画质插件、字幕轨。
// 循环/片头片尾在 usePlaybackMarkers；「结束/片尾后做什么」在 services/playback-flow。
import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  danmakuFetch,
  formatError,
  isTauri,
  playerAddSubtitle,
  playerPickSubtitle,
  playerPrefs,
  playerSetAudioTrack,
  playerSetEnhance,
  playerSetSubtitleTrack,
  pluginOverview,
  pluginSetEnabled,
  pluginSetPreset,
} from '@/api'
import type { DanmakuOverlayItem, PlayerState, PluginInfo } from '@/types'
import {
  DEFAULT_DANMAKU_COLOR,
  DEFAULT_DANMAKU_FONT_FAMILY,
  DEFAULT_DANMAKU_FONT_WEIGHT,
  normalizeDanmakuColor,
  normalizeDanmakuFontFamily,
  normalizeDanmakuFontWeight,
} from '@/utils/danmaku'

type Notify = (text: string, level?: 'success' | 'info' | 'warning' | 'error') => unknown

type DanmakuArea = 'quarter' | 'half' | 'threeQuarter' | 'full'

const PREF_DANMAKU = 'vbox.player.danmaku'
const PREF_SUBTITLE_LAST = 'vbox.player.subtitle-last'
const PREF_DANMAKU_SETTINGS = 'vbox.player.danmaku-settings'
const PREF_FILTERS_LAST = 'vbox.player.filters-last'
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

function readStringPref(key: string, fallback = ''): string {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : raw
  } catch {
    return fallback
  }
}

function writeStringPref(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // localStorage 不可用时仅内存态
  }
}

function readJsonPref<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function writeJsonPref(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // localStorage 不可用时仅内存态
  }
}

function normalizeDanmakuArea(value: unknown, fallback: DanmakuArea = 'quarter'): DanmakuArea {
  return value === 'quarter' || value === 'half' || value === 'threeQuarter' || value === 'full'
    ? value
    : fallback
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, num))
}

interface DanmakuSettings {
  opacity: number
  speed: number
  fontSize: number
  area: DanmakuArea
  fontFamily: typeof DEFAULT_DANMAKU_FONT_FAMILY
  fontWeight: number
  color: string
}

const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  opacity: 0.9,
  speed: 150,
  fontSize: 16,
  area: 'quarter',
  fontFamily: DEFAULT_DANMAKU_FONT_FAMILY,
  fontWeight: DEFAULT_DANMAKU_FONT_WEIGHT,
  color: DEFAULT_DANMAKU_COLOR,
}

function readDanmakuSettings(): DanmakuSettings {
  const stored = readJsonPref<Partial<DanmakuSettings>>(PREF_DANMAKU_SETTINGS)
  if (!stored || typeof stored !== 'object') return { ...DEFAULT_DANMAKU_SETTINGS }
  return {
    opacity: clampNumber(stored.opacity, 0.1, 1, DEFAULT_DANMAKU_SETTINGS.opacity),
    speed: clampNumber(stored.speed, 60, 320, DEFAULT_DANMAKU_SETTINGS.speed),
    fontSize: clampNumber(stored.fontSize, 12, 30, DEFAULT_DANMAKU_SETTINGS.fontSize),
    area: normalizeDanmakuArea(stored.area, DEFAULT_DANMAKU_SETTINGS.area),
    fontFamily: normalizeDanmakuFontFamily(stored.fontFamily, DEFAULT_DANMAKU_SETTINGS.fontFamily),
    fontWeight: normalizeDanmakuFontWeight(stored.fontWeight, DEFAULT_DANMAKU_SETTINGS.fontWeight),
    color: normalizeDanmakuColor(stored.color, DEFAULT_DANMAKU_SETTINGS.color),
  }
}

interface SavedFilterState {
  id: string
  preset: string
}

function readSavedFilters(): SavedFilterState[] {
  const raw = readJsonPref<unknown>(PREF_FILTERS_LAST)
  if (!Array.isArray(raw)) return []
  const out: SavedFilterState[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({ id, preset: typeof item.preset === 'string' ? item.preset : '' })
  }
  return out
}

function writeSavedFilters(items: SavedFilterState[]) {
  if (!items.length) return
  writeJsonPref(PREF_FILTERS_LAST, items)
}

export function usePlayerExtras(options: {
  playerState: Readonly<Ref<PlayerState>>
  ui: { notify: Notify }
  title: ComputedRef<string>
  seriesName: ComputedRef<string>
  setRate: (rate: number) => Promise<void>
}) {
  const { playerState, ui, title, seriesName } = options

  /* ---------------- 本地偏好 ---------------- */

  const danmaku = ref(readBoolPref(PREF_DANMAKU, false))
  /** 画质增强档位（Anime4K 超分）：持久化在 player.json，由后端在 player_open 时应用 */
  const enhance = ref('off')

  watch(danmaku, (value) => writeBoolPref(PREF_DANMAKU, value))

  /* ---------------- 弹幕外观（宿主播放器与插件控制条共用；关闭弹幕后保留设置） ---------------- */

  const storedDanmaku = readDanmakuSettings()
  const danmakuOpacity = ref(storedDanmaku.opacity)
  const danmakuSpeed = ref(storedDanmaku.speed)
  const danmakuFontSize = ref(storedDanmaku.fontSize)
  const danmakuArea = ref<DanmakuArea>(storedDanmaku.area)
  const danmakuFontFamily = ref(storedDanmaku.fontFamily)
  const danmakuFontWeight = ref(storedDanmaku.fontWeight)
  const danmakuColor = ref(storedDanmaku.color)

  watch(
    [
      danmakuOpacity,
      danmakuSpeed,
      danmakuFontSize,
      danmakuArea,
      danmakuFontFamily,
      danmakuFontWeight,
      danmakuColor,
    ],
    () => {
      writeJsonPref(PREF_DANMAKU_SETTINGS, {
        opacity: danmakuOpacity.value,
        speed: danmakuSpeed.value,
        fontSize: danmakuFontSize.value,
        area: danmakuArea.value,
        fontFamily: danmakuFontFamily.value,
        fontWeight: danmakuFontWeight.value,
        color: danmakuColor.value,
      } satisfies DanmakuSettings)
    },
  )

  function setDanmakuOpacity(value: number) {
    danmakuOpacity.value = clampNumber(value, 0.1, 1, danmakuOpacity.value)
  }

  function setDanmakuSpeed(value: number) {
    danmakuSpeed.value = Math.round(clampNumber(value, 60, 320, danmakuSpeed.value))
  }

  function setDanmakuFontSize(value: number) {
    danmakuFontSize.value = Math.round(clampNumber(value, 12, 30, danmakuFontSize.value))
  }

  function setDanmakuArea(value: DanmakuArea) {
    danmakuArea.value = normalizeDanmakuArea(value, danmakuArea.value)
  }

  function setDanmakuFontFamily(value: unknown) {
    danmakuFontFamily.value = normalizeDanmakuFontFamily(value, danmakuFontFamily.value)
  }

  function setDanmakuFontWeight(value: number) {
    danmakuFontWeight.value = normalizeDanmakuFontWeight(value, danmakuFontWeight.value)
  }

  function setDanmakuColor(value: unknown) {
    danmakuColor.value = normalizeDanmakuColor(value, danmakuColor.value)
  }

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

  /** 默认超分插件 Anime4K 也走普通插件机制：旧版四档「画质」由它的启用状态 + 预设反推。 */
  function syncEnhanceFromPlugins() {
    const bundled = pluginItems.value.find((plugin) => plugin.id === BUNDLED_PLUGIN_ID)
    if (!bundled) return
    enhanceFromPlugins = true
    const preset = bundled.preset || 'standard'
    enhance.value = bundled.enabled && ENHANCE_PRESETS.includes(preset) ? preset : 'off'
  }

  /** 当前启用的滤镜插件快照（记住上一次开启的内容，供控制栏点击一键关闭/恢复） */
  function activePluginSnapshot(): SavedFilterState[] {
    return pluginItems.value
      .filter((plugin) => plugin.enabled)
      .map((plugin) => ({ id: plugin.id, preset: plugin.preset || '' }))
  }

  async function loadPlugins() {
    try {
      const overview = await pluginOverview()
      // 安全模式下后端不加载插件，浮层也不展示，避免误导为「已生效」
      pluginItems.value = overview.disabled
        ? []
        : overview.plugins.map((plugin) => ({
            ...plugin,
            available:
              plugin.status !== 'error' &&
              (plugin.shaders.length > 0 ||
                plugin.videoFilters.length > 0 ||
                plugin.audioFilters.length > 0),
          }))
      if (!overview.disabled) {
        syncEnhanceFromPlugins()
        const active = activePluginSnapshot()
        if (active.length) writeSavedFilters(active)
      }
    } catch {
      pluginItems.value = []
    }
  }

  let filterToggleBusy = false

  /** 控制栏「滤镜」按钮点击：有启用的滤镜则全部关闭并记住，否则恢复上次启用的一组（或默认内置插件） */
  async function toggleFilters() {
    if (filterToggleBusy) return
    filterToggleBusy = true
    try {
      const active = pluginItems.value.filter((plugin) => plugin.enabled)
      if (active.length) {
        writeSavedFilters(activePluginSnapshot())
        for (const plugin of active) {
          await pluginSetEnabled(plugin.id, false).catch(() => {})
        }
        await loadPlugins()
        ui.notify('已关闭全部滤镜', 'info')
        return
      }

      const available = new Map(
        pluginItems.value
          .filter((plugin) => plugin.status !== 'error')
          .map((plugin) => [plugin.id, plugin] as const),
      )
      const targets: Array<{ plugin: PluginInfo; preset: string }> = []
      for (const saved of readSavedFilters()) {
        const plugin = available.get(saved.id)
        if (!plugin) continue
        const preset = saved.preset && plugin.shaders.some((shader) => shader.id === saved.preset)
          ? saved.preset
          : plugin.preset || plugin.shaders[0]?.id || ''
        targets.push({ plugin, preset })
      }
      if (!targets.length) {
        const fallback =
          available.get(BUNDLED_PLUGIN_ID) ||
          pluginItems.value.find(
            (plugin) =>
              plugin.status !== 'error' &&
              (plugin.shaders.length > 0 ||
                plugin.videoFilters.length > 0 ||
                plugin.audioFilters.length > 0),
          )
        if (fallback) {
          targets.push({
            plugin: fallback,
            preset:
              fallback.id === BUNDLED_PLUGIN_ID
                ? fallback.preset || 'standard'
                : fallback.preset || fallback.shaders[0]?.id || '',
          })
        }
      }
      if (!targets.length) return

      for (const { plugin, preset } of targets) {
        if (preset && plugin.shaders.some((shader) => shader.id === preset)) {
          await pluginSetPreset(plugin.id, preset).catch(() => {})
        }
        await pluginSetEnabled(plugin.id, true).catch(() => {})
      }
      await loadPlugins()
      ui.notify(`已开启 ${targets.length} 个滤镜`, 'info')
    } finally {
      filterToggleBusy = false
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

  /** 上次启用的字幕轨（换集 / 重新打开后优先恢复；不存在时退回第一条可用字幕） */
  const lastSubtitleId = ref(readStringPref(PREF_SUBTITLE_LAST))
  watch(activeSubtitle, (id) => {
    if (!id) return
    lastSubtitleId.value = id
    writeStringPref(PREF_SUBTITLE_LAST, id)
  })

  /** 顶部信息条展示的当前音轨文案（名称 + 编码，关闭时显示「静音」） */
  const activeAudioLabel = computed(() => {
    if (playerState.value.activeAudioId === 'no') return '静音'
    const track = audioTracks.value.find((t) => t.id === playerState.value.activeAudioId)
    if (!track) return ''
    return [track.label, track.codec?.toUpperCase()].filter(Boolean).join(' ')
  })

  async function onSelectSubtitle(id: string) {
    if (id) {
      lastSubtitleId.value = id
      writeStringPref(PREF_SUBTITLE_LAST, id)
    }
    try {
      await playerSetSubtitleTrack(id || 'no')
    } catch (e) {
      console.warn('[VBox] 切换字幕轨失败：', e)
    }
  }

  /** 控制栏字幕按钮点击：开启时记住上次字幕轨，关闭时只关字幕不清空记忆 */
  async function toggleSubtitle() {
    if (activeSubtitle.value) {
      await onSelectSubtitle('')
      return
    }
    const tracks = subtitleTracks.value
    if (!tracks.length) return
    const target = tracks.find((track) => track.id === lastSubtitleId.value) || tracks[0]
    if (target) await onSelectSubtitle(target.id)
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

  /* ---------------- 切集后的弹幕刷新 ---------------- */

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
    danmakuOpacity,
    danmakuSpeed,
    danmakuFontSize,
    danmakuArea,
    danmakuFontFamily,
    danmakuFontWeight,
    danmakuColor,
    danmakuItems,
    danmakuEpoch,
    enhance,
    pluginItems,
    subtitleTracks,
    audioTracks,
    activeSubtitle,
    activeAudio,
    activeAudioLabel,
    subtitleDialogOpen,
    onlineSubtitleQuery,
    loadEnhance,
    loadPlugins,
    onEnhance,
    onTogglePlugin,
    toggleFilters,
    onSelectPluginPreset,
    loadDanmakuForCurrent,
    toggleDanmaku,
    toggleSubtitle,
    onSelectSubtitle,
    onSelectAudio,
    onLoadSubtitle,
    onSearchOnlineSubtitle,
    onOnlineSubtitleLoaded,
    onRate,
    setDanmakuOpacity,
    setDanmakuSpeed,
    setDanmakuFontSize,
    setDanmakuArea,
    setDanmakuFontFamily,
    setDanmakuFontWeight,
    setDanmakuColor,
  }
}
