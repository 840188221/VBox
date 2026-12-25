// 应用插件目录：已安装插件 + 开发插件（本地目录），统一生成左侧导航入口。
// 插件运行时本身不常驻内存；这里只读取清单，真正打开页面时由 plugin 页面创建会话。
import { defineStore } from 'pinia'
import * as api from '@/api'
import type {
  AppPluginInfo,
  AppPluginRepoOverview,
  ExtDevSessionInfo,
  PluginWindowInfo,
} from '@/types'

export interface PluginUpdateEntry {
  id: string
  name: string
  currentVersion: string
  latestVersion: string
  source: string
  icon: string | null
}

export interface PluginNavEntry {
  /** 打开会话使用的 key：安装插件为插件 ID，开发插件为 dev- 开头 key */
  key: string
  pluginId: string
  pluginName: string
  title: string
  icon: string | null
  /** 插件清单声明的图标（data URL / 图片地址），侧栏优先于 nav.icon 展示 */
  pluginIcon: string | null
  page: string
  order: number
  isDev: boolean
}

export const usePluginsStore = defineStore('plugins', {
  state: () => ({
    installed: [] as AppPluginInfo[],
    dev: [] as ExtDevSessionInfo[],
    loaded: false,
    repoOverview: null as AppPluginRepoOverview | null,
    /** 当前打开中的插件独立窗口（主窗口据此显示占位与「缩回弹窗」） */
    popupWindows: [] as PluginWindowInfo[],
    updatesChecking: false,
    updatesError: '',
  }),

  getters: {
    /** 已安装插件在任意仓库索引中的可用更新（按插件 id 去重） */
    availableUpdates(state): PluginUpdateEntry[] {
      const map = new Map<string, PluginUpdateEntry>()
      for (const repo of state.repoOverview?.repos ?? []) {
        for (const plugin of repo.plugins) {
          if (!plugin.updateAvailable || !plugin.latest || !plugin.installedVersion) continue
          if (map.has(plugin.id)) continue
          map.set(plugin.id, {
            id: plugin.id,
            name: plugin.name,
            currentVersion: plugin.installedVersion,
            latestVersion: plugin.latest.version,
            source: plugin.source,
            icon: plugin.icon,
          })
        }
      }
      return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
    },
    updateCount(): number {
      return this.availableUpdates.length
    },
    /** 侧栏入口：仅已启用插件、以及当前登记的开发插件 */
    navItems(state): PluginNavEntry[] {
      const entries: PluginNavEntry[] = []
      for (const plugin of state.installed) {
        if (!plugin.enabled) continue
        for (const nav of plugin.nav) {
          entries.push({
            key: plugin.id,
            pluginId: plugin.id,
            pluginName: plugin.name,
            title: nav.title,
            icon: nav.icon,
            pluginIcon: plugin.icon,
            page: nav.page,
            order: nav.order,
            isDev: false,
          })
        }
      }
      for (const session of state.dev) {
        if (!session.enabled || !session.available) continue
        for (const nav of session.contributes.nav) {
          entries.push({
            key: session.key,
            pluginId: session.pluginId,
            pluginName: session.name,
            title: nav.title,
            icon: nav.icon,
            pluginIcon: session.icon,
            page: nav.page,
            order: nav.order,
            isDev: true,
          })
        }
      }
      return entries.sort(
        (a, b) =>
          a.order - b.order ||
          a.pluginName.localeCompare(b.pluginName) ||
          a.page.localeCompare(b.page),
      )
    },
  },

  actions: {
    async refresh() {
      const [installedResult, devResult] = await Promise.allSettled([
        api.appPluginOverview(),
        api.appPluginDevOverview(),
      ])
      if (installedResult.status === 'fulfilled') {
        this.installed = installedResult.value.plugins
      }
      if (devResult.status === 'fulfilled') {
        this.dev = devResult.value
      }
      this.loaded = true
    },
    setRepoOverview(overview: AppPluginRepoOverview | null) {
      this.repoOverview = overview
    },
    setPopupWindows(list: PluginWindowInfo[]) {
      this.popupWindows = list.map((item) => ({
        key: String(item.key ?? ''),
        page: String(item.page ?? ''),
      }))
    },
    markPopupWindowOpen(key: string, page: string) {
      const k = String(key ?? '')
      const p = String(page ?? '')
      if (!k) return
      if (this.popupWindows.some((item) => item.key === k && item.page === p)) return
      this.popupWindows.push({ key: k, page: p })
    },
    markPopupWindowClosed(key: string, page: string) {
      const k = String(key ?? '')
      const p = String(page ?? '')
      this.popupWindows = this.popupWindows.filter(
        (item) => !(item.key === k && item.page === p),
      )
    },
    isPopupWindowOpen(key: string, page: string): boolean {
      return this.popupWindows.some((item) => item.key === key && item.page === (page ?? ''))
    },
    /** 检查插件仓库更新；默认复用本会话已加载的索引，force=true 强制联网刷新 */
    async checkPluginUpdates(force = false): Promise<PluginUpdateEntry[]> {
      if (this.updatesChecking) return this.availableUpdates
      if (!force && this.repoOverview) return this.availableUpdates
      this.updatesChecking = true
      this.updatesError = ''
      try {
        this.repoOverview = await api.appPluginRepoRefresh()
      } catch (error) {
        this.updatesError = api.formatError(error)
      } finally {
        this.updatesChecking = false
      }
      return this.availableUpdates
    },
  },
})
