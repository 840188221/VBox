// SPDX-License-Identifier: GPL-3.0-only
// Ported from the upstream hongguo playback resolver `single-registered-profile` factory.
import { Buffer, randomBytes, type RandomSource } from './crypto'
import { createFailure, type ProtocolFailure } from './errors'
import { networkDiagnostic } from './network-diagnostic'
import type { HttpFn } from './types'

export const ua =
  'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)'
export const endpoint = 'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/video_model/v1/'

export interface RegisteredProfileQuery {
  deviceID?: string
  installID?: string
}

export function query(d: RegisteredProfileQuery): Record<string, string> {
  return {
    aid: '8662',
    app_name: 'novelread',
    version_code: '73532',
    version_name: '7.3.5.32',
    manifest_version_code: '73532',
    update_version_code: '73532',
    channel: 'update_64',
    device_platform: 'android',
    os: 'android',
    ssmix: 'a',
    device_type: '25053RT47C',
    device_brand: 'Redmi',
    language: 'zh',
    os_api: '36',
    os_version: '16',
    resolution: '1280*2772',
    dpi: '520',
    ac: 'wifi',
    device_id: d.deviceID || '',
    iid: d.installID || '',
  }
}

export function uuid(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return b
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

export interface RegisteredIdentity {
  deviceID: string
  installID: string
}

function accountError(message: string, status?: number): ProtocolFailure {
  return createFailure(message, 'ACCOUNT_DEVICE', status)
}

export async function register(http: HttpFn): Promise<RegisteredIdentity> {
  const stamp = Date.now()
  const cdid = uuid()
  const clientudid = uuid()
  const h = {
    display_name: '红果免费短剧',
    aid: 8662,
    app_version: '7.3.5.32',
    version_code: 73532,
    manifest_version_code: 73532,
    update_version_code: 73532,
    channel: 'update_64',
    package: 'com.phoenix.read',
    app_language: 'zh',
    os: 'Android',
    os_version: '16',
    os_api: 36,
    device_model: '25053RT47C',
    device_brand: 'Redmi',
    device_manufacturer: 'Xiaomi',
    cpu_abi: 'arm64-v8a',
    density_dpi: 520,
    display_density: 'xxhdpi',
    resolution: '2772x1280',
    language: 'zh',
    timezone: 8,
    access: 'wifi',
    openudid: randomBytes(8).toString('hex'),
    clientudid,
    cdid,
    region: 'CN',
    tz_name: 'Asia/Shanghai',
    tz_offset: 28800,
    sim_region: 'cn',
    device_platform: 'android',
    not_request_sender: 0,
    is_system_app: 0,
    sdk_flavor: 'china',
    rom: 'OS2.0',
    rom_version: 'BP2A.250605.031.A3',
  }
  const q = query({})
  delete (q as Record<string, string | undefined>).device_id
  delete (q as Record<string, string | undefined>).iid
  const params: Record<string, string> = Object.assign({}, q, {
    req_id: uuid(),
    _rticket: String(stamp),
  })
  delete (params as Record<string, string | undefined>).device_id
  delete (params as Record<string, string | undefined>).iid
  const raw = Buffer.from(
    JSON.stringify({ magic_tag: 'ss_app_log', header: h, _gen_time: stamp }),
  )
  const encoded = Object.keys(params)
    .sort()
    .map(
      (k) =>
        encodeURIComponent(k) + '=' + encodeURIComponent(params[k]).replace(/\*/g, '%2A'),
    )
    .join('&')
  let res
  try {
    res = await http(
      'POST',
      'https://log.snssdk.com/service/2/device_register/?' + encoded,
      { 'User-Agent': ua, Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
      raw,
      8000,
    )
  } catch (error) {
    if (error instanceof Error && ((error as ProtocolFailure).code === 'ACCOUNT_DEVICE' || error.name === 'AbortError')) {
      throw error
    }
    const failure = accountError('匿名播放身份注册失败', 502)
    failure.stage = 'device_register'
    failure.network_reason = networkDiagnostic(error)
    throw failure
  }
  const error = accountError('匿名播放身份注册失败', res.status)
  if (res.status !== 200) throw error
  let p: any
  try {
    p = JSON.parse(
      res.body
        .toString('utf8')
        .replace(/("(?:device_id|install_id)"\s*:\s*)(\d{16,})/g, '$1"$2"'),
    )
  } catch {
    throw error
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw error
  const d = String(p.device_id_str || p.device_id || '')
  const i = String(p.install_id_str || p.install_id || '')
  if (
    !/^[0-9]{1,32}$/.test(d) ||
    !/[1-9]/.test(d) ||
    !/^[0-9]{1,32}$/.test(i) ||
    !/[1-9]/.test(i)
  ) {
    throw error
  }
  return { deviceID: d, installID: i }
}

export type { RandomSource }
