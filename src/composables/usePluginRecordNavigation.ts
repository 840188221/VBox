// 点击插件来源的收藏/历史记录时，跳到对应插件页面。
import { useRouter } from 'vue-router'
import { usePluginsStore } from '@/store/plugins'
import { pluginIdFromSourceKey, sourceKeyForSiteKey } from '@/utils/librarySource'

export function usePluginRecordNavigation() {
  const router = useRouter()
  const plugins = usePluginsStore()

  /** 返回 true 表示这是插件来源记录，已处理跳转 */
  function openPluginRecord(siteKey: string): boolean {
    const pluginId = pluginIdFromSourceKey(sourceKeyForSiteKey(siteKey))
    if (!pluginId) return false
    const installed = plugins.installed.find((plugin) => plugin.id === pluginId)
    const dev = plugins.dev.find((item) => item.pluginId === pluginId)
    const page = installed?.nav[0]?.page || dev?.contributes.nav[0]?.page
    void router.push({
      name: 'plugin',
      params: { key: pluginId, ...(page ? { page } : {}) },
    })
    return true
  }

  return { openPluginRecord }
}
