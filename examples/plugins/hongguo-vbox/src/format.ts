// SPDX-License-Identifier: GPL-3.0-only
// Pure presentation helpers for parsed playback options and error messages.
import type { PlaybackOption } from './protocol/types'

export function formatDuration(seconds: number): string {
  const total = Math.floor(Number(seconds) || 0)
  if (!Number.isFinite(total) || total <= 0) return '未知时长'
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`
}

export function formatTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

export function formatCount(value: number): string {
  const count = Number(value)
  if (!Number.isFinite(count) || count <= 0) return '0'
  const compact = (n: number): string => n.toFixed(1).replace(/\.0$/, '')
  if (count >= 100_000_000) return `${compact(count / 100_000_000)}亿`
  if (count >= 10_000) return `${compact(count / 10_000)}万`
  return String(Math.floor(count))
}

export function codecLabel(codec: string): string {
  const value = (codec || '').trim()
  const lower = value.toLowerCase()
  if (!lower) return '未知编码'
  if (lower === 'h264' || lower === 'avc' || lower === 'avc1') return 'H.264'
  if (lower === 'h265' || lower === 'hevc') return 'H.265'
  if (lower === 'bytevc1' || lower === 'bytevc2') return lower
  return value
}

export function qualityLabel(option: PlaybackOption): string {
  if (option.Quality) return option.Quality
  if (option.Height > 0) return `${option.Height}P`
  return '未知清晰度'
}

export function formatResolution(option: PlaybackOption): string {
  if (option.Width > 0 && option.Height > 0) return `${option.Width} × ${option.Height}`
  return '分辨率未知'
}

export function modeLabel(mode: string): string {
  if (mode === 'auto') return '自动'
  if (mode === 'software') return '软解兼容'
  return '默认'
}

export function stageLabel(stage: string): string {
  const labels: Record<string, string> = {
    multi_video_model: '视频模型接口',
    video_tab: '视频页接口',
    device_register: '设备注册接口',
    fallback_api: '备用视频接口',
    resolver_js: '解析器',
    network: '网络请求',
  }
  return labels[stage] || stage || '未知阶段'
}

const ERROR_TEXT: Record<string, string> = {
  INVALID_VIDEO_ID: '视频 ID 无效：请输入 1–32 位纯数字。',
  INVALID_CODEC_MODE: '清晰度模式无效，请重新选择。',
  INVALID_CONTENT_TYPE: '内容类型无效：请输入 1–16 位纯数字。',
  UPSTREAM_TIMEOUT: '请求超时，请检查网络后重试。',
  E_NOT_ALLOWED: '请求被 VBox 宿主拦截：目标主机不在插件白名单内，或请求头不合规。',
  E_PERMISSION_DENIED: '缺少所需权限，插件无法完成该操作。',
  E_NOT_SUPPORTED: '当前 VBox 版本不支持所需能力。',
  VBOX_CRYPTO_UNAVAILABLE: '当前 VBox 不支持 SDK 同步加密原语（vbox.crypto），无法完成解析签名；请升级 VBox 后重试。',
  VIDEO_MODEL_EMPTY: '接口没有返回数据，请稍后重试；视频 ID 可能无效或接口已调整。',
  VIDEO_MODEL_MISSING: '接口响应中缺少视频模型数据。',
  VIDEO_MODEL_LIST_EMPTY: '没有找到可播放的清晰度（可能仅返回了不兼容的编码或加密项）。',
  VIDEO_MODEL_MISMATCH: '接口返回的视频信息与请求不匹配。',
  VIDEO_MODEL_BUSINESS: '接口返回业务错误：视频可能不存在、已下架、受版权/区域限制，或触发了站点风控。',
  VIDEO_MODEL_HTTP: '接口返回了异常 HTTP 状态。',
  DEVICE_REGISTER_HTTP: '匿名设备注册失败（HTTP 异常）。',
  DEVICE_REGISTER_INVALID: '匿名设备注册响应无效，接口协议可能已变更。',
  ACCOUNT_DEVICE: '匿名设备注册失败，站点可能限制了设备注册或触发了风控。',
  RESOLVER_SCRIPT_FAILED: '解析过程发生错误，请稍后重试。',
  FALLBACK_API_REDIRECT: '备用接口重定向异常。',
  FALLBACK_API_HTTP: '备用接口请求失败。',
  FALLBACK_API_BUSINESS: '备用接口返回业务错误。',
  FALLBACK_API_INVALID: '备用接口响应无效。',
  FALLBACK_API_MISMATCH: '备用接口返回的视频信息不匹配。',
}

export function friendlyError(code: string): string {
  if (ERROR_TEXT[code]) return ERROR_TEXT[code]
  if (code.startsWith('FALLBACK_API_')) return '备用播放接口解析失败。'
  return '解析失败，请稍后重试或检查视频 ID 是否正确。'
}

export function buildTitle(vid: string, option: PlaybackOption): string {
  return `红果短剧-${vid}-${qualityLabel(option)}-${codecLabel(option.Codec)}`
}

export function formatOptionText(vid: string, option: PlaybackOption): string {
  const lines = [
    `视频 ID：${vid}`,
    `清晰度：${qualityLabel(option)}`,
    `编码：${codecLabel(option.Codec)}（${option.Codec || '未知'}）`,
    `分辨率：${formatResolution(option)}`,
    `时长：${formatDuration(option.Duration)}`,
    `地址：${option.URL}`,
  ]
  if (option.Key) lines.push(`解密密钥：${option.Key}`)
  return lines.join('\n')
}

export function formatAllOptions(
  vid: string,
  options: PlaybackOption[],
  meta: { codecMode: string; contentType: string },
): string {
  const header = [
    `视频 ID：${vid}`,
    `清晰度模式：${modeLabel(meta.codecMode)}`,
    `内容类型：${meta.contentType}`,
    `清晰度数量：${options.length}`,
  ].join('\n')
  return [header, ...options.map((option, index) => `--- #${index + 1} ---\n${formatOptionText(vid, option)}`)].join('\n\n')
}

export function formatHostError(error: unknown): string {
  const source = (error || {}) as { code?: unknown; message?: unknown }
  const message = typeof source.message === 'string' && source.message ? source.message : '未知错误'
  const code = typeof source.code === 'string' && source.code ? ` (${source.code})` : ''
  return message + code
}
