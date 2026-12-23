// 应用插件目录：已安装插件 + 开发插件（本地目录），统一生成左侧导航入口。
// 插件运行时本身不常驻内存；这里只读取清单，真正打开页面时由 plugin 页面创建会话。
import { defineStore } from 'pinia'
import * as api from '@/api'
import type { AppPluginInfo, ExtDevSessionInfo } from '@/types'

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
  }),

  getters: {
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
  },
})
