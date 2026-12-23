// 全局 UI 状态：主题（配色 × 亮/暗/跟随系统）、侧栏折叠、全局提示 toast
// 主题 class 的取值完全对齐 src/styles/theme.scss（听墨桌面端主题移植）：
//   html.theme-<亮色主题>   /   html.dark.theme-<暗色主题>
import { defineStore } from 'pinia'
import {
  windowBackdropMode,
  windowRestartApp,
  windowSaveBackdrop,
  windowSetBackdrop,
  windowSetBackdropDark,
  windowSetZoom,
} from '@/api'
import type {
  ThemeHue,
  ThemeMode,
  ToastLevel,
  ToastMessage,
  UiPersist,
  WindowBackdropMode,
} from '@/types'

const STORAGE_KEY = 'vbox.ui'
/** 侧栏自动折叠阈值（窗口 < 960px 折叠为图标模式，frontend-design.md §2.3） */
export const SIDEBAR_COLLAPSE_WIDTH = 960

/** 7 组配色 × 亮/暗 = 14 套主题；class 名必须与 theme.scss 中的选择器完全一致 */
export const THEME_HUES: ThemeHue[] = [
  {
    key: 'coral-rose',
    label: '赤霞',
    light: 'coral-rose',
    dark: 'crimson',
    colors: ['#CF6A60', '#F8EFEF', '#D47A7A', '#1E1818'],
  },
  {
    key: 'autumn-field',
    label: '暖橙',
    light: 'autumn-field',
    dark: 'ember',
    colors: ['#D49A6A', '#F8F2EA', '#CE9A6A', '#1E1C18'],
  },
  {
    key: 'sandalwood',
    label: '金砂',
    light: 'sandalwood',
    dark: 'gold',
    colors: ['#B89A6A', '#F5F0E6', '#BAA67A', '#1C1C18'],
  },
  {
    key: 'ink-green',
    label: '翠微',
    light: 'ink-green',
    dark: 'forest',
    colors: ['#4A6640', '#F4F6EF', '#6A9A7A', '#161C18'],
  },
  {
    key: 'frost-moon',
    label: '霜月',
    light: 'frost-moon',
    dark: 'night-blue',
    colors: ['#5A7A8A', '#F8F9FA', '#5BC0BE', '#1A2332'],
  },
  {
    key: 'ocean-blue',
    label: '蔚蓝',
    light: 'ocean-blue',
    dark: 'sapphire',
    colors: ['#3A5A7A', '#EBF0F5', '#6A8AB0', '#161A24'],
  },
  {
    key: 'lavender-mist',
    label: '烟紫',
    light: 'lavender-mist',
    dark: 'twilight-purple',
    colors: ['#6A5A7A', '#F5F2F8', '#BBA9C9', '#1E1A2E'],
  },
]

export const DEFAULT_HUE = 'ink-green'

function readPersisted(): Partial<UiPersist> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as Partial<UiPersist>
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

export const WINDOW_BACKDROP_MODES: WindowBackdropMode[] = [
  'off',
  'acrylic',
  'mica',
  'mica-art',
]

/** 界面缩放档位：100%–150%，步进 5% */
export const UI_ZOOM_LEVELS: number[] = Array.from({ length: 11 }, (_, i) => 100 + i * 5)
export const DEFAULT_BACKDROP_TRANSPARENCY = 40
export const DEFAULT_BACKGROUND_BLUR = 12
export const DEFAULT_BACKGROUND_MASK = 50

function normalizeZoom(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 100
  const stepped = Math.round(n / 5) * 5
  return Math.min(150, Math.max(100, stepped))
}

function normalizeBlur(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return DEFAULT_BACKGROUND_BLUR
  return Math.min(40, Math.max(0, Math.round(n)))
}

function normalizeTransparency(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return DEFAULT_BACKDROP_TRANSPARENCY
  return Math.min(100, Math.max(0, Math.round(n)))
}

function normalizeMask(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return DEFAULT_BACKGROUND_MASK
  return Math.min(100, Math.max(0, Math.round(n)))
}

function isBackdropMode(value: unknown): value is WindowBackdropMode {
  return typeof value === 'string' && WINDOW_BACKDROP_MODES.includes(value as WindowBackdropMode)
}

function isTauriDesktop(): boolean {
  try {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  } catch {
    return false
  }
}

/** 默认窗口背景：仅 Windows 桌面端默认亚克力；浏览器预览 / macOS 默认关闭。 */
function defaultBackdrop(): WindowBackdropMode {
  try {
    const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
    return isTauriDesktop() && isWindows ? 'acrylic' : 'off'
  } catch {
    return 'off'
  }
}

function resolveBackdrop(saved: Partial<UiPersist>): WindowBackdropMode {
  if (isBackdropMode(saved.backdrop)) return saved.backdrop
  // 旧版持久化只有 acrylic 布尔值，按旧语义迁移。
  if (typeof saved.acrylic === 'boolean') return saved.acrylic ? 'acrylic' : 'off'
  return defaultBackdrop()
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}

let seq = 0
/** 同文案提示去重窗口（§13.1）：1.5s 内重复的同一句只保留第一条 */
let lastNotice: { text: string; at: number; id: number } | null = null
let inited = false

/** 全局提示默认自动关闭时间（ms）：2s；悬停暂停、点击后常显 */
const NOTICE_AUTO_DISMISS_MS = 2000
/** 每条提示的自动关闭定时器（不放进 Pinia state，避免被序列化） */
const noticeTimers = new Map<number, number>()
/** 当前鼠标悬停中的提示 id（悬停期间不自动关闭） */
const hoveredNotices = new Set<number>()

export const useUiStore = defineStore('ui', {
  state: () => ({
    /** 主题模式：跟随系统 / 亮色 / 暗色 */
    mode: 'system' as ThemeMode,
    /** 当前配色（THEME_HUES 的 key） */
    hue: DEFAULT_HUE,
    /** 侧栏是否折叠为图标模式 */
    sidebarCollapsed: false,
    /** 窗口背景材质：off / acrylic / mica / mica-art（互斥） */
    backdrop: defaultBackdrop(),
    /** 界面透明度（0=不透明，100=高透明） */
    backdropTransparency: DEFAULT_BACKDROP_TRANSPARENCY,
    /** 仅侧边栏与标题栏应用背景材质 */
    backdropShellOnly: false,
    /** 自定义背景图 data URL */
    backgroundImage: '',
    /** 背景图模糊半径（px） */
    backgroundBlur: DEFAULT_BACKGROUND_BLUR,
    /** 背景图遮罩浓度（0–100） */
    backgroundMask: DEFAULT_BACKGROUND_MASK,
    /** 界面缩放百分比（100–150） */
    zoom: 100,
    /** 全局提示（最多同时 3 条，4s 自动消失） */
    notices: [] as ToastMessage[],
  }),

  getters: {
    /** 当前配色的元数据（含亮/暗主题 class 名） */
    hueDef(state): ThemeHue {
      return THEME_HUES.find((h) => h.key === state.hue) ?? THEME_HUES[3]
    },
    /** 实际解析出的明暗模式 */
    resolvedMode(state): 'light' | 'dark' {
      if (state.mode === 'light' || state.mode === 'dark') return state.mode
      return systemPrefersDark() ? 'dark' : 'light'
    },
    isDark(): boolean {
      return this.resolvedMode === 'dark'
    },
    /** 当前主题 class（便于调试/测试） */
    themeClass(): string {
      const def = this.hueDef
      return this.isDark ? `dark theme-${def.dark}` : `theme-${def.light}`
    },
    /** 当前模式的中文名 */
    modeLabel(state): string {
      return state.mode === 'system' ? '跟随系统' : state.mode === 'dark' ? '暗色' : '亮色'
    },
    latestNotice(state): ToastMessage | null {
      return state.notices.length ? state.notices[state.notices.length - 1] : null
    },
  },

  actions: {
    /** 应用启动时调用一次：读取持久化偏好、应用主题、监听系统主题与窗口尺寸 */
    init() {
      if (inited) return
      inited = true
      const saved = readPersisted()
      if (saved.mode === 'system' || saved.mode === 'light' || saved.mode === 'dark') {
        this.mode = saved.mode
      }
      if (saved.hue && THEME_HUES.some((h) => h.key === saved.hue)) {
        this.hue = saved.hue
      }
      this.sidebarCollapsed =
        typeof saved.sidebarCollapsed === 'boolean'
          ? saved.sidebarCollapsed
          : window.innerWidth < SIDEBAR_COLLAPSE_WIDTH
      // 背景材质：老版本只有 acrylic 布尔值，自动迁移到 backdrop。
      this.backdrop = resolveBackdrop(saved)
      this.backdropTransparency = normalizeTransparency(saved.backdropTransparency)
      this.backdropShellOnly = typeof saved.backdropShellOnly === 'boolean' ? saved.backdropShellOnly : false
      this.backgroundImage =
        typeof saved.backgroundImage === 'string' && saved.backgroundImage.startsWith('data:image/')
          ? saved.backgroundImage
          : ''
      this.backgroundBlur = normalizeBlur(saved.backgroundBlur)
      this.backgroundMask = normalizeMask(saved.backgroundMask)
      this.zoom = normalizeZoom(saved.zoom)
      this.applyTheme(false)
      void this.syncBackdropOnStartup()
      void this.applyZoom()

      // 跟随系统：仅在 mode === 'system' 时生效
      try {
        const media = window.matchMedia('(prefers-color-scheme: dark)')
        media.addEventListener('change', () => {
          if (this.mode === 'system') this.applyTheme()
        })
      } catch {
        /* 环境不支持 matchMedia 时忽略 */
      }

      // 窗口宽度变化 → 只自动折叠（< 960px 图标模式），不自动展开：
      // 展开 / 折叠由用户在标题栏最左侧手动控制，避免拉扯用户的显式选择
      window.addEventListener('resize', () => {
        // WebView 缩放也会触发 resize / 改变 innerWidth，这里按实际窗口宽度判断，
        // 避免放大界面时侧栏被误判成小窗口而自动折叠。
        const logicalWidth = window.innerWidth * (normalizeZoom(this.zoom) / 100)
        if (logicalWidth < SIDEBAR_COLLAPSE_WIDTH && !this.sidebarCollapsed) {
          this.sidebarCollapsed = true
        }
      })
    },

    /** 把当前主题写入 <html>，并清除 index.html 的首屏兜底背景色 */
    applyTheme(syncNative = true) {
      const def = this.hueDef
      const dark = this.resolvedMode === 'dark'
      // 只维护 dark / theme-* 两类，保留 glass-on / acrylic-on 等其它类：
      // 整串覆盖 className 会把背景材质标记冲掉，导致切换主题后透明外壳失效。
      const root = document.documentElement
      root.classList.toggle('dark', dark)
      for (const cls of Array.from(root.classList)) {
        if (cls.startsWith('theme-')) root.classList.remove(cls)
      }
      root.classList.add(`theme-${dark ? def.dark : def.light}`)
      root.style.backgroundColor = ''
      this.applyBackdropClasses()
      if (syncNative) void this.syncBackdropDark()
      this.persist()
    },

    /** 把窗口背景模式、透明度与背景图同步到 <html>（glass-on 同时决定外壳与卡片半透明背景） */
    applyBackdropClasses() {
      const root = document.documentElement
      const mode = this.backdrop
      const hasImage = Boolean(this.backgroundImage)
      const dark = this.resolvedMode === 'dark'
      root.classList.toggle('glass-on', mode !== 'off' || hasImage)
      root.classList.toggle('acrylic-on', mode === 'acrylic')
      root.classList.toggle('mica-on', mode === 'mica')
      root.classList.toggle('mica-art-on', mode === 'mica-art')
      root.classList.toggle('glass-shell-only', mode !== 'off' && this.backdropShellOnly)
      root.classList.toggle('has-bg-image', hasImage)
      root.dataset.backdrop = mode
      if (hasImage) {
        root.style.setProperty('--app-bg-image', `url("${this.backgroundImage}")`)
        root.style.setProperty('--app-bg-blur', `${normalizeBlur(this.backgroundBlur)}px`)
        root.style.setProperty('--app-bg-mask-pct', `${normalizeMask(this.backgroundMask)}%`)
      } else {
        root.style.removeProperty('--app-bg-image')
        root.style.removeProperty('--app-bg-blur')
        root.style.removeProperty('--app-bg-mask-pct')
      }
      // 透明度 0 = 不透明实底，40 = 当前默认玻璃观感，100 = 高透出背景。
      // 暗色模式保留最低面板/外壳底雾，避免 100% 透明度时文字失去对比度。
      const t = normalizeTransparency(this.backdropTransparency) / 100
      const remain = Math.max(0, 1 - t)
      const clampPct = (value: number, min = 0) =>
        Math.max(min, Math.min(100, Math.round(value)))
      const minShell = dark ? 18 : 8
      const minBg2 = dark ? 45 : 20
      const minOverlay = dark ? 58 : 25
      const minCard = dark ? 38 : 16
      root.style.setProperty(
        '--glass-bg-pct',
        `${clampPct(100 * Math.pow(remain, 1.7), minShell)}%`,
      )
      root.style.setProperty(
        '--glass-bg2-pct',
        `${clampPct(100 * Math.pow(remain, 0.55), minBg2)}%`,
      )
      root.style.setProperty(
        '--glass-overlay-pct',
        `${clampPct(100 * Math.pow(remain, 0.65), minOverlay)}%`,
      )
      root.style.setProperty(
        '--glass-card-pct',
        `${clampPct(100 * Math.pow(remain, 2.5), minCard)}%`,
      )
    },

    /** 调整界面透明度（仅背景材质 / 背景图生效，实时更新 CSS 变量并持久化） */
    setBackdropTransparency(value: number) {
      const next = normalizeTransparency(value)
      if (next === this.backdropTransparency) return
      this.backdropTransparency = next
      this.applyBackdropClasses()
      this.persist()
    },

    /** 仅侧边栏与标题栏应用背景效果（内容区保持不透明） */
    setBackdropShellOnly(enabled: boolean) {
      if (this.backdropShellOnly === enabled) return
      this.backdropShellOnly = enabled
      this.applyBackdropClasses()
      this.persist()
    },

    setBackgroundImage(dataUrl: string): boolean {
      if (!dataUrl.startsWith('data:image/')) return false
      const previous = this.backgroundImage
      this.backgroundImage = dataUrl
      this.applyBackdropClasses()
      if (!this.persist()) {
        this.backgroundImage = previous
        this.applyBackdropClasses()
        this.notify('背景图片过大，无法保存到本地存储', 'warning')
        return false
      }
      return true
    },

    clearBackgroundImage() {
      if (!this.backgroundImage) return
      this.backgroundImage = ''
      this.applyBackdropClasses()
      this.persist()
    },

    setBackgroundBlur(value: number) {
      const next = normalizeBlur(value)
      if (next === this.backgroundBlur) return
      this.backgroundBlur = next
      this.applyBackdropClasses()
      this.persist()
    },

    /** 调整背景图遮罩浓度（0=无遮罩，100=完全遮住背景图） */
    setBackgroundMask(value: number) {
      const next = normalizeMask(value)
      if (next === this.backgroundMask) return
      this.backgroundMask = next
      this.applyBackdropClasses()
      this.persist()
    },

    /** 应用界面缩放（WebView 缩放；浏览器预览用 CSS zoom 兜底） */
    async applyZoom() {
      const scale = normalizeZoom(this.zoom) / 100
      if (isTauriDesktop()) {
        document.documentElement.style.zoom = ''
        try {
          const ok = await windowSetZoom(scale)
          if (!ok) document.documentElement.style.zoom = scale === 1 ? '' : String(scale)
        } catch {
          document.documentElement.style.zoom = scale === 1 ? '' : String(scale)
        }
      } else {
        document.documentElement.style.zoom = scale === 1 ? '' : String(scale)
      }
    },

    /** 设置界面缩放百分比（100–200，步进 5） */
    setZoom(value: number) {
      const next = normalizeZoom(value)
      if (next === this.zoom) return
      this.zoom = next
      this.persist()
      void this.applyZoom()
    },

    /**
     * 启动时核对后端持久化模式与前端本地偏好：
     * - 一致：只同步主题明暗（Mica / Mica Art 的 DWM 深色属性），绝不重复 apply，
     *   避免运行中 clear/apply 引发亚克力偶发失效；
     * - 不一致（旧版本迁移 / 配置文件丢失）：按前端偏好应用一次并写回后端。
     */
    async syncBackdropOnStartup() {
      if (!isTauriDesktop()) return
      try {
        const nativeMode = await windowBackdropMode()
        if (nativeMode !== this.backdrop) {
          const applied = await windowSetBackdrop(this.backdrop, this.isDark)
          if (this.backdrop !== 'off' && !applied) {
            this.backdrop = 'off'
            this.applyBackdropClasses()
            this.persist()
            this.notify('当前环境不支持所选窗口背景效果，已关闭', 'warning')
          }
        } else {
          await windowSetBackdropDark(this.isDark)
        }
      } catch {
        // 非 Tauri / 命令不可用：静默忽略
      }
    },

    /** 主题明暗切换时同步 Mica / Mica Art 的深色属性 */
    async syncBackdropDark() {
      if (!isTauriDesktop()) return
      try {
        await windowSetBackdropDark(this.isDark)
      } catch {
        // 忽略
      }
    },

    /** 保存偏好：正式构建重启应用让新进程一次性应用；开发模式直接运行时应用（app.restart 会连带关掉 Vite） */
    async commitBackdropChange(mode: WindowBackdropMode) {
      if (!isTauriDesktop()) return
      if (import.meta.env.DEV) {
        try {
          const applied = await windowSetBackdrop(mode, this.isDark)
          if (mode !== 'off' && !applied) {
            this.backdrop = 'off'
            this.applyBackdropClasses()
            this.persist()
            await windowSaveBackdrop('off', this.isDark).catch(() => {})
            this.notify('当前环境不支持所选窗口背景效果，已关闭', 'warning')
          }
        } catch {
          this.notify('应用窗口背景效果失败', 'warning')
        }
        return
      }
      try {
        await windowSaveBackdrop(mode, this.isDark)
      } catch {
        // 保存失败也继续重启，重启后前端会再次同步
      }
      this.notify('正在重启应用以应用窗口背景效果…', 'info')
      await new Promise((resolve) => window.setTimeout(resolve, 450))
      try {
        await windowRestartApp()
      } catch {
        this.notify('重启应用失败，请手动重启以应用效果', 'warning')
      }
    },

    /** 切换窗口背景材质（互斥；Windows 桌面端会自动重启应用确保生效） */
    setBackdrop(mode: WindowBackdropMode) {
      if (!isBackdropMode(mode) || mode === this.backdrop) return
      this.backdrop = mode
      this.applyBackdropClasses()
      this.persist()
      void this.commitBackdropChange(mode)
    },

    /** 恢复默认外观：跟随系统 + 默认配色 + 默认窗口背景 */
    resetAppearance() {
      this.mode = 'system'
      this.hue = DEFAULT_HUE
      this.backdropTransparency = DEFAULT_BACKDROP_TRANSPARENCY
      this.backdropShellOnly = false
      this.backgroundImage = ''
      this.backgroundBlur = DEFAULT_BACKGROUND_BLUR
      this.backgroundMask = DEFAULT_BACKGROUND_MASK
      this.zoom = 100
      void this.applyZoom()
      const next = defaultBackdrop()
      if (next !== this.backdrop) {
        this.backdrop = next
        this.applyTheme(false)
        void this.commitBackdropChange(next)
        return
      }
      this.applyTheme()
    },

    persist(): boolean {
      try {
        const data: UiPersist = {
          mode: this.mode,
          hue: this.hue,
          sidebarCollapsed: this.sidebarCollapsed,
          backdrop: this.backdrop,
          backdropTransparency: this.backdropTransparency,
          backdropShellOnly: this.backdropShellOnly,
          backgroundImage: this.backgroundImage || undefined,
          backgroundBlur: this.backgroundBlur,
          backgroundMask: this.backgroundMask,
          zoom: this.zoom,
          // 兼容旧版本读取：仅 acrylic 模式写 true
          acrylic: this.backdrop === 'acrylic',
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
        return true
      } catch {
        /* 存储不可用时忽略 */
        return false
      }
    },

    setMode(mode: ThemeMode) {
      this.mode = mode
      this.applyTheme()
    },

    setHue(hue: string) {
      if (!THEME_HUES.some((h) => h.key === hue)) return
      this.hue = hue
      this.applyTheme()
    },

    /** 侧栏主题按钮：亮色 → 暗色 → 跟随系统 → 亮色 */
    cycleMode() {
      const order: ThemeMode[] = ['light', 'dark', 'system']
      const next = order[(order.indexOf(this.mode) + 1) % order.length]
      this.setMode(next)
    },

    setSidebarCollapsed(collapsed: boolean) {
      this.sidebarCollapsed = collapsed
      this.persist()
    },

    toggleSidebar() {
      this.setSidebarCollapsed(!this.sidebarCollapsed)
    },

    /** 弹出全局提示（默认 2s 自动消失，最多同时 3 条；悬停暂停，点击后常显） */
    notify(text: string, level: ToastLevel = 'info') {
      if (!text) return -1
      const now = Date.now()
      if (lastNotice && lastNotice.text === text && now - lastNotice.at < 1500) {
        return lastNotice.id
      }
      const id = ++seq
      this.notices.push({ id, text, level })
      if (this.notices.length > 3) this.notices.shift()
      lastNotice = { text, at: now, id }
      this.armNoticeTimer(id)
      return id
    },

    /** 启动（或重启）某条提示的自动关闭计时器 */
    armNoticeTimer(id: number) {
      const existing = noticeTimers.get(id)
      if (existing !== undefined) window.clearTimeout(existing)
      noticeTimers.set(
        id,
        window.setTimeout(() => {
          noticeTimers.delete(id)
          if (hoveredNotices.has(id)) return
          this.dismissNotice(id)
        }, NOTICE_AUTO_DISMISS_MS),
      )
    },

    /** 鼠标移入：暂停自动关闭（移开后恢复计时） */
    hoverNotice(id: number) {
      hoveredNotices.add(id)
      const t = noticeTimers.get(id)
      if (t !== undefined) {
        window.clearTimeout(t)
        noticeTimers.delete(id)
      }
    },

    /** 鼠标移开：恢复自动关闭计时 */
    leaveNotice(id: number) {
      hoveredNotices.delete(id)
      this.armNoticeTimer(id)
    },

    /** 点击提示：常显，等待用户手动关闭 */
    pinNotice(id: number) {
      const t = noticeTimers.get(id)
      if (t !== undefined) {
        window.clearTimeout(t)
        noticeTimers.delete(id)
      }
      hoveredNotices.delete(id)
      const notice = this.notices.find((n) => n.id === id)
      if (notice) notice.pinned = true
    },

    dismissNotice(id: number) {
      const t = noticeTimers.get(id)
      if (t !== undefined) {
        window.clearTimeout(t)
        noticeTimers.delete(id)
      }
      hoveredNotices.delete(id)
      this.notices = this.notices.filter((n) => n.id !== id)
    },

    clearNotices() {
      for (const t of noticeTimers.values()) window.clearTimeout(t)
      noticeTimers.clear()
      hoveredNotices.clear()
      this.notices = []
      lastNotice = null
    },
  },
})
