// 收藏 / 历史 / 下载共用的「来源」定义与过滤规则。
// 内置来源：点播 / 云盘 / 直播；插件记录使用 siteKey = plugin:<pluginId>。
import type { SolarIconName } from '@/icons/solar'

export type LibrarySourceKind = 'all' | 'vod' | 'live' | 'cloud' | 'plugin'

export interface LibrarySourceOption {
  key: string
  label: string
  icon: SolarIconName
  /** 插件清单声明的图标（图片 / data URL）；有值时优先于 icon 显示 */
  iconImage?: string | null
  kind: LibrarySourceKind
  pluginId?: string
}

export const LIBRARY_BUILTIN_SOURCES: LibrarySourceOption[] = [
  { key: 'all', label: '全部', icon: 'playlist', kind: 'all' },
  { key: 'vod', label: '点播', icon: 'clapperboard', kind: 'vod' },
  { key: 'cloud', label: '云盘', icon: 'cloud-storage', kind: 'cloud' },
  { key: 'live', label: '直播', icon: 'videocamera', kind: 'live' },
]

export function pluginSourceKey(pluginId: string): string {
  return `plugin:${pluginId}`
}

export function pluginIdFromSourceKey(sourceKey: string): string {
  return sourceKey.startsWith('plugin:') ? sourceKey.slice('plugin:'.length) : ''
}

export function sourceKeyForSiteKey(siteKey: string): string {
  const value = (siteKey || '').trim()
  if (value.startsWith('plugin:')) return value
  if (value.startsWith('cloud:')) return 'cloud'
  if (value.startsWith('live:')) return 'live'
  return 'vod'
}

export function matchesLibrarySource(siteKey: string, sourceKey: string): boolean {
  const wanted = (sourceKey || '').trim()
  if (!wanted || wanted === 'all') return true
  return sourceKeyForSiteKey(siteKey) === wanted
}

export function builtinSourceLabel(sourceKey: string): string {
  return LIBRARY_BUILTIN_SOURCES.find((source) => source.key === sourceKey)?.label ?? '来源'
}
