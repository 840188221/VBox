// SPDX-License-Identifier: GPL-3.0-only
// Ported from the upstream hongguo playback resolver `model-pure` factory.
import { Buffer, aesCbcDecryptNoPad, parseExactJSON } from './crypto'
import { deviceKey } from './device-pure'
import { createFailure, type ProtocolFailure } from './errors'
import type { PlaybackOption } from './types'

export function trim(value: unknown): string {
  return String(value == null ? '' : value).replace(/^\s+|\s+$/g, '')
}

export function number(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

export function fail(
  message: string,
  status?: number,
  code?: string,
  stage?: string,
): ProtocolFailure {
  return createFailure(message, code || 'PROVIDER_ERROR', status, stage)
}

export { parseExactJSON }

export function bitCount(value: number): number {
  let count = 0
  let v = value
  while (v) {
    count++
    v &= v - 1
  }
  return count
}

export function base36(value: number): number {
  if (value >= 48 && value <= 57) return value - 48
  if (value >= 97 && value <= 122) return value - 97 + 10
  if (value >= 65 && value <= 90) return value - 65 + 10
  return -1
}

export function decodeSpade(value: string): Buffer {
  let raw: Buffer
  try {
    raw = Buffer.from(value, 'base64')
  } catch {
    raw = Buffer.alloc(0)
  }
  if (!raw.length) {
    try {
      raw = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
    } catch {
      // keep raw empty
    }
  }
  if (raw.length < 3 || raw.length > 1024) throw fail('spade_a 无效')
  const tagLength = (raw[0] ^ raw[1] ^ raw[2]) - 48
  const length = raw.length - tagLength - 1
  if (tagLength < 1 || length < 33 || length >= raw.length) throw fail('spade_a 结构无效')
  const seed = raw[raw.length - tagLength - 2] ^ raw[raw.length - tagLength - 1]
  const tag = Buffer.alloc(tagLength)
  for (let i = 0; i < tagLength; i++) tag[i] = raw[raw.length - tagLength + i] ^ seed
  const tagText = tag.toString()
  if (tagText === 'app_v2' || tagText === 'web_v2') throw fail('spade_a 格式不支持')
  const decoded = Buffer.alloc(length)
  const previous = [250, 85]
  for (let i = 0; i < length; i++) {
    const current = raw[i + 1]
    const prev = previous[i % 2]
    decoded[i] = ((prev ^ current) - 21 - bitCount(i)) & 255
    previous[i % 2] = current
  }
  const keyLength = base36(decoded[0])
  if (keyLength < 0 || keyLength >= 36 || length - keyLength - 1 !== 32) {
    throw fail('spade_a 密钥载荷无效')
  }
  const keyText = decoded.subarray(1, 33).toString()
  if (!/^[0-9a-fA-F]{32}$/.test(keyText)) throw fail('CENC 密钥无效')
  return Buffer.from(keyText, 'hex')
}

export function modelString(value: unknown): string {
  if (typeof value === 'string') return trim(value)
  if (value == null) return ''
  return String(value)
}

export function modelRows(value: unknown): any[] {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  return Object.keys(value as Record<string, unknown>)
    .map((key) => (value as Record<string, unknown>)[key])
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
}

export function asMap(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : null
}

export function businessCode(envelope: unknown): string {
  const env = asMap(envelope)
  const code = env && (env.code == null ? env.Code : env.code)
  if (modelString(code)) return modelString(code)
  const data = asMap(env && env.data)
  return modelString(data && (data.code == null ? data.Code : data.code))
}

export function modelURL(raw: string, model: Record<string, any>): string {
  if (!modelString(model.key_seed)) {
    if (/^https:\/\//i.test(raw)) return raw
    try {
      return Buffer.from(raw, 'base64').toString()
    } catch {
      return ''
    }
  }
  try {
    const seed = Buffer.from(modelString(model.key_seed), 'base64')
    const bytes = Buffer.from(raw, 'base64')
    if (
      !seed.length ||
      bytes.length < 20 ||
      bytes[0] !== 0xa8 ||
      bytes[2] !== 1 ||
      bytes[3] !== 0 ||
      (bytes.length - 4) % 16
    ) {
      return ''
    }
    const key = deviceKey(seed)
    let plain = aesCbcDecryptNoPad(key.subarray(0, 16), key.subarray(16, 32), bytes.subarray(4))
    const pad = plain[plain.length - 1]
    if (pad >= 1 && pad <= 16 && pad <= plain.length) {
      let valid = true
      for (let i = plain.length - pad; i < plain.length; i++) {
        if (plain[i] !== pad) {
          valid = false
          break
        }
      }
      if (valid) plain = Buffer.from(plain.subarray(0, plain.length - pad))
    }
    return plain.toString().replace(/\x00+$/, '')
  } catch {
    return ''
  }
}

export function isByteVC2(codec: unknown): boolean {
  return /^(bytevc2|bvc2)$/i.test(String(codec || ''))
}

export function onlyByteVC2(model: Record<string, any>): boolean {
  const rows = modelRows(model.video_list)
  return (
    rows.length > 0 &&
    rows.every((row) =>
      isByteVC2((row && row.codec_type) || (row && row.video_meta && row.video_meta.codec_type)),
    )
  )
}

export function sameFallbackVideo(
  reference: Record<string, any>,
  candidate: Record<string, any>,
): boolean {
  const a = modelString(reference.video_id)
  const b = modelString(candidate.video_id)
  const x = Number(reference.video_duration)
  const y = Number(candidate.video_duration)
  return !(a && b && a !== b) && !(x > 0 && y > 0 && Math.abs(x - y) > 0.5)
}

export function fallbackCodecURL(raw: string, codec: string): string {
  const at = raw.indexOf('?')
  const base = at < 0 ? raw : raw.slice(0, at)
  const query = at < 0 ? '' : raw.slice(at + 1)
  const parts = query
    ? query.split('&').filter((part) => {
        let key = part.split('=')[0]
        try {
          key = decodeURIComponent(key.replace(/\+/g, ' '))
        } catch {
          // keep raw key
        }
        return key !== 'codec_type' && key !== 'force_codec'
      })
    : []
  // Preserve the raw signed query, including encoding and parameter order.
  return base + '?' + parts.concat([codec]).join('&')
}

export function fallbackAPI(value: unknown): string {
  if (typeof value === 'string') {
    const text = trim(value)
    let parsed: any
    try {
      parsed = parseExactJSON(text)
    } catch {
      return text
    }
    if (Array.isArray(parsed)) return fallbackAPI(parsed[0])
    if (parsed && typeof parsed === 'object') return fallbackAPI(parsed.fallback_api)
    return text
  }
  if (Array.isArray(value)) return value.length ? fallbackAPI(value[0]) : ''
  if (value && typeof value === 'object') {
    return fallbackAPI((value as Record<string, unknown>).fallback_api)
  }
  return ''
}

export function playbackQuery(
  device: { installID?: string; deviceID?: string; cdid?: string },
  stamp: number,
): Record<string, string> {
  return {
    _rticket: String(stamp),
    ac: 'wifi',
    aid: '8662',
    app_name: 'novelread',
    channel: 'update_64',
    cdid: device.cdid || '',
    compliance_status: '0',
    device_brand: 'Redmi',
    device_id: device.deviceID || '',
    device_platform: 'android',
    device_type: '25053RT47C',
    dpi: '520',
    dragon_device_type: 'phone',
    host_abi: 'arm64-v8a',
    iid: device.installID || '',
    is_android_pad_screen: '0',
    language: 'zh',
    manifest_version_code: '71332',
    need_personal_recommend: '1',
    os: 'android',
    os_api: '36',
    os_version: '16',
    player_so_load: '1',
    pv_player: '71332',
    resolution: '1280*2772',
    ssmix: 'a',
    update_version_code: '71332',
    version_code: '71332',
    version_name: '7.1.3.32',
  }
}

export function videoTabQuery(
  device: { installID?: string; deviceID?: string; cdid?: string },
  stamp: number,
  vid: string,
): Record<string, string> {
  const query = playbackQuery(device, stamp)
  Object.assign(query, {
    player_so_load: '1',
    video_id: String(vid),
    video_id_type: '0',
    device_level: '1',
    need_all_video_definition: '1',
    need_mp4_align: '0',
    use_os_player: '0',
    video_platform: '1024',
    source: '0',
    from_video_id: '',
  })
  return query
}

export function decodeModel(value: unknown): any {
  if (typeof value === 'string') {
    try {
      return parseExactJSON(value)
    } catch {
      // fall through to the raw value
    }
  }
  return value
}

export function videoTabEnvelope(vid: string, root: any): any {
  const data = asMap(root && root.data)
  if (!data) return null
  const rows = asMap(data.video_model_data) || data
  let row = asMap(rows[String(vid)])
  if (!row && data.video_model != null) row = data
  if (!row) {
    Object.keys(rows).some((key) => {
      const candidate = asMap(rows[key])
      if (candidate && candidate.video_model != null) {
        row = candidate
        return true
      }
      return false
    })
  }
  if (!row || row.video_model == null) return null
  const model = decodeModel(row.video_model)
  const out: Record<string, any> = {}
  out[String(vid)] = { video_model: model }
  return { code: 0, data: out }
}

export function videoTabEnvelopeExact(vid: string, root: any): any {
  const data = asMap(root && root.data)
  if (!data) return null
  const rows = asMap(data.video_model_data) || data
  const row = asMap(rows[String(vid)])
  if (!row || row.video_model == null) return null
  const model = decodeModel(row.video_model)
  if (!model || typeof model !== 'object' || Array.isArray(model)) return null
  const out: Record<string, any> = {}
  out[String(vid)] = { video_model: model }
  return { code: 0, data: out }
}

export type { PlaybackOption }
