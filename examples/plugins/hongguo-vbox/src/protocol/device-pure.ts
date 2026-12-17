// SPDX-License-Identifier: GPL-3.0-only
// Ported from the upstream hongguo playback resolver `device-pure` factory.
import {
  Buffer,
  aesCbcDecryptNoPad,
  aesCbcEncryptNoPad,
  gzipSync,
  gunzipSync,
  parseExactJSON,
  randomBytes,
  sha512,
} from './crypto'
import { createFailure, type ProtocolFailure } from './errors'
import type { LocalDeviceSeed } from './types'

export const UA =
  'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)'

const TT_MAGIC_BYTES = [0x74, 0x63, 0x05, 0x10, 0x00, 0x00] as const
const DEVICE_KEY_TAIL_HEX =
  '4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58'
let deviceKeyTail: Buffer | null = null

function getDeviceKeyTail(): Buffer {
  if (!deviceKeyTail) deviceKeyTail = Buffer.from(DEVICE_KEY_TAIL_HEX, 'hex')
  return deviceKeyTail
}

export function hasTTMagic(bytes: Uint8Array): boolean {
  if (bytes.length < TT_MAGIC_BYTES.length) return false
  for (let i = 0; i < TT_MAGIC_BYTES.length; i++) {
    if (bytes[i] !== TT_MAGIC_BYTES[i]) return false
  }
  return true
}

export function trim(value: unknown): string {
  return String(value == null ? '' : value).replace(/^\s+|\s+$/g, '')
}

export function str(value: unknown): string {
  return value == null ? '' : String(value)
}

export function validID(value: unknown): boolean {
  return /^[0-9]{1,32}$/.test(trim(value))
}

export function fail(message: string, status?: number, code?: string): ProtocolFailure {
  return createFailure(message, code || 'ACCOUNT_ERROR', status || 502)
}

// parseExactJSON is re-exported from the SDK-backed crypto facade below.
export { parseExactJSON }

export function uuid(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return b
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
}

export function device(): LocalDeviceSeed {
  return {
    cdid: uuid(),
    clientudid: uuid(),
    openudid: randomBytes(8).toString('hex'),
    created: Date.now(),
  }
}

export function appQuery(seed: {
  device_id?: string
  install_id?: string
  device?: LocalDeviceSeed
}): Record<string, string> {
  const q: Record<string, string> = {
    ac: 'wifi',
    aid: '8662',
    app_name: 'novelread',
    channel: 'update_64',
    device_brand: 'Redmi',
    device_id: seed.device_id || '',
    device_platform: 'android',
    device_type: '25053RT47C',
    dpi: '520',
    iid: seed.install_id || '',
    language: 'zh',
    manifest_version_code: '73532',
    os: 'android',
    os_api: '36',
    os_version: '16',
    resolution: '1280*2772',
    ssmix: 'a',
    update_version_code: '73532',
    version_code: '73532',
    version_name: '7.3.5.32',
  }
  if (seed.device) {
    q.cdid = seed.device.cdid
    q.openudid = seed.device.openudid
  }
  return q
}

export function sortedQuery(values: Record<string, unknown>): string {
  return Object.keys(values)
    .sort()
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(String(values[key])))
    .join('&')
}

export function le32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0, 0)
  return b
}

export function protocolDevicePayload(d: LocalDeviceSeed, stamp: number): Buffer {
  const h = {
    aid: 8662,
    access: 'wifi',
    app_version: '7.3.5.32',
    app_version_minor: '',
    channel: 'update_64',
    device_brand: 'Redmi',
    device_manufacturer: 'Redmi',
    device_model: '25053RT47C',
    device_category: 'phone',
    device_platform: 'android',
    os: 'Android',
    os_api: 36,
    os_version: '16',
    density_dpi: 520,
    display_density: 'xxxhdpi',
    resolution: '2772x1280',
    language: 'zh',
    timezone: 8,
    tz_name: 'Asia/Shanghai',
    tz_offset: 28800,
    region: 'CN',
    package: 'com.phoenix.read',
    version_code: 73532,
    manifest_version_code: 73532,
    update_version_code: 73532,
    apk_first_install_time: d.created,
    cdid: d.cdid,
    clientudid: d.clientudid,
    openudid: d.openudid,
    cpu_abi: 'arm64-v8a',
    display_name: '红果短剧',
    sdk_version: '3.7.2',
    sdk_target_version: 29,
    sdk_flavor: 'china',
    guest_mode: 0,
    is_system_app: 0,
    not_request_sender: 0,
    oaid_may_support: true,
    ipv6_list: [] as string[],
    sim_serial_number: [] as string[],
    custom: {
      is_android_fold: 0,
      filter_warn: 0,
      web_ua: '',
      is_android_pad: 0,
      client_ipv4: '',
    },
  }
  return Buffer.from(JSON.stringify({ magic_tag: 'ss_app_log', header: h, _gen_time: stamp }))
}

export function deviceKey(seed: Uint8Array): Buffer {
  const h = sha512(seed)
  return sha512(Buffer.concat([h, getDeviceKeyTail()]))
}

export function ttEncrypt(plain: Uint8Array, seed: Uint8Array): Buffer {
  const zipped = gzipSync(plain, { level: 9 })
  Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0]).copy(zipped, 0)
  const hash = sha512(zipped)
  let p = Buffer.concat([hash, zipped])
  const pad = 16 - (p.length % 16)
  p = Buffer.concat([p, Buffer.alloc(pad, pad)])
  const key = deviceKey(seed)
  const cipher = aesCbcEncryptNoPad(key.subarray(0, 16), key.subarray(16, 32), p)
  return Buffer.concat([
    Buffer.from([0x74, 0x63, 5, 0x10, 0, 0]),
    Buffer.from(seed),
    cipher,
  ])
}

export function ttDecrypt(input: Uint8Array): Buffer {
  const bytes = Buffer.from(input)
  if (
    bytes.length < 118 ||
    bytes[0] !== 0x74 ||
    bytes[1] !== 0x63 ||
    (bytes.length - 38) % 16 !== 0
  ) {
    throw fail('设备注册响应无效', 502, 'ACCOUNT_DEVICE')
  }
  const seed = Buffer.from(bytes.subarray(6, 38))
  const key = deviceKey(seed)
  let p = aesCbcDecryptNoPad(key.subarray(0, 16), key.subarray(16, 32), bytes.subarray(38))
  const pad = p[p.length - 1]
  if (pad < 1 || pad > 16) throw fail('设备注册响应无效', 502, 'ACCOUNT_DEVICE')
  p = Buffer.from(p.subarray(0, p.length - pad))
  if (p.length < 64) throw fail('设备注册响应无效', 502, 'ACCOUNT_DEVICE')
  const hash = sha512(p.subarray(64))
  if (hash.toString('hex') !== Buffer.from(p.subarray(0, 64)).toString('hex')) {
    throw fail('设备注册响应校验失败', 502, 'ACCOUNT_DEVICE')
  }
  return gunzipSync(p.subarray(64))
}
