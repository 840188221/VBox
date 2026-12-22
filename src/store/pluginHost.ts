// 插件宿主保活状态：插件页面常驻默认布局，切到其它页面 / 浮窗切换时只改变
// 可见性与布局，不销毁 iframe 与后端会话。浮窗是主窗口内容区内的可拖动面板，
// 与停靠态共用同一个 iframe，因此弹出 / 缩回不会重新加载插件页面。
import { defineStore } from 'pinia'

export const usePluginHostStore = defineStore('pluginHost', {
  state: () => ({
    /** 首次进入插件路由后一直为 true，此后不再卸载插件页面 */
    mounted: false,
    key: '',
    page: '',
    /** 当前路由是否停在插件页（浮窗模式下离开路由也保持显示） */
    routeVisible: false,
    /** 是否处于浮窗态 */
    floating: false,
    /** 浮窗拖动 / 缩放 / 显隐变化时递增，用于通知插件页重新同步视频洞 */
    layoutTick: 0,
  }),

  getters: {
    visible(state): boolean {
      return state.mounted && (state.routeVisible || state.floating)
    },
  },

  actions: {
    syncRoute(name: string | symbol | null | undefined, key: string, page: string) {
      if (name === 'plugin' && key) {
        const changed = this.key !== key || this.page !== page
        this.mounted = true
        this.key = key
        this.page = page
        this.routeVisible = true
        // 切到另一个插件入口时回到停靠态；返回同一插件则保留浮窗状态
        if (changed && this.floating) {
          this.floating = false
          this.layoutTick += 1
        }
        return
      }
      this.routeVisible = false
    },
    setFloating(value: boolean) {
      if (this.floating === value) return
      this.floating = value
      this.layoutTick += 1
    },
    toggleFloating() {
      this.setFloating(!this.floating)
    },
    touchLayout() {
      this.layoutTick += 1
    },
  },
})
