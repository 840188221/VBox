// SPDX-License-Identifier: GPL-3.0-only
// Anonymous registration and full v5 query adapted from OOIUa/hongguo-android
// v0.8.0, commit 12e373137e33f0155cbc33484dfdfdfa632c9906, and the upstream
// hongguo playback resolver `official-playback` factory.
import { Buffer, md5, randomBytes } from './crypto'
import {
  device as newLocalDevice,
  parseExactJSON,
  protocolDevicePayload,
  str,
  ttDecrypt,
  ttEncrypt,
  uuid,
  validID,
} from './device-pure'
import type { ProtocolFailure } from './errors'
import { medusa, helios, tuneKeys, type V5Values } from './playback-v5-sign'
import { signPlayer } from './player-sign'
import vectors from './official-signing-vectors.json'
import type { DeviceIds, HttpFn, LocalDeviceSeed } from './types'

export const REGISTER =
  'https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1'
export const REGISTER_UA =
  'com.phoenix.read/72232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3)'
export const TAB =
  'https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/'
export const TAB_UA =
  'com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)'

function hasTTHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x74 &&
    bytes[1] === 0x63 &&
    bytes[2] === 5 &&
    bytes[3] === 0x10 &&
    bytes[4] === 0 &&
    bytes[5] === 0
  )
}

export interface OfficialIdentity extends DeviceIds {
  egdi: string
}

function raise(code: string): never {
  const error = new Error(code) as ProtocolFailure
  error.code = code
  error.stage = 'device_register'
  throw error
}

export function payload(d: LocalDeviceSeed, stamp: number): Buffer {
  return Buffer.from(
    JSON.stringify({
      magic_tag: 'ss_app_log',
      header: {
        display_name: '红果免费短剧',
        update_version_code: 73932,
        manifest_version_code: 73932,
        app_version_minor: '7.3.9.32',
        aid: 8662,
        channel: 'update_64',
        package: 'com.phoenix.read',
        app_version: '7.3.9.32',
        version_code: 73932,
        sdk_version: '3.7.0-rc.34-fanqie-xiaoshuo',
        sdk_target_version: 29,
        git_hash: '3a88f4e',
        os: 'Android',
        os_version: '16',
        os_api: 36,
        device_model: '25053RT47C',
        device_brand: 'Redmi',
        device_manufacturer: 'Redmi',
        cpu_abi: 'arm64-v8a',
        release_build: 'b5e187f',
        density_dpi: 520,
        display_density: 'mdpi',
        resolution: '1280x2772',
        language: 'zh',
        timezone: 8,
        access: 'wifi',
        not_request_sender: 0,
        carrier: 'CHINA MOBILE',
        mcc_mnc: '46000',
        rom: 'eng.root.20231116.160340',
        rom_version: 'W528JS release-keys',
        cdid: d.cdid,
        sig_hash: '56a962410c494bbaf0b58dba20cae56f',
        openudid: d.openudid,
        clientudid: d.clientudid,
        ipv6_list: [] as string[],
        region: 'CN',
        tz_name: 'Asia/Shanghai',
        tz_offset: 28800,
        sim_region: 'cn',
        sim_serial_number: [] as string[],
        oaid_may_support: false,
        req_id: uuid(),
        device_platform: 'android',
        custom: {
          account_region_src: 'fallback',
          account_region: 'cn',
          host_bit: 64,
          dragon_device_type: 'phone',
        },
        pre_installed_channel: '',
        apk_first_install_time: stamp,
        is_system_app: 0,
        sdk_flavor: 'china',
        guest_mode: 0,
      },
      _gen_time: stamp,
    }),
  )
}

function freshInstallSeed(): string {
  let out = '1'
  for (const byte of randomBytes(15)) out += String(byte % 10)
  return out
}

async function registerOnce(
  http: HttpFn,
  extraQuery: string,
): Promise<OfficialIdentity> {
  const d = newLocalDevice()
  const stamp = Date.now()
  const body = ttEncrypt(payload(d, stamp), randomBytes(32))
  const headers: Record<string, string> = {
    'User-Agent': REGISTER_UA,
    Accept: 'application/json',
    'Content-Type': 'application/octet-stream;tt-data=a',
    'log-encode-type': 'gzip',
    'x-ss-dp': '8662',
    'x-ss-req-ticket': String(stamp),
    'x-vc-bdturing-sdk-version': '4.0.3.cn',
    lc: '101',
    'sdk-version': '2',
    'passport-sdk-version': '5051452',
    'x-neptune': '-8|50:51:59:30:40:47:49:39',
    'x-ss-stub': md5(body).toString('hex').toUpperCase(),
  }
  const r = await http('POST', REGISTER + extraQuery, headers, body)
  if (r.status !== 200) raise('DEVICE_REGISTER_HTTP')
  let bytes = r.body
  let root: any
  try {
    if (hasTTHeader(bytes)) bytes = ttDecrypt(bytes)
    root = parseExactJSON(bytes.toString('utf8'))
  } catch {
    raise('DEVICE_REGISTER_INVALID')
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) raise('DEVICE_REGISTER_INVALID')
  const did = str(root.device_id_str || root.device_id)
  const iid = str(root.install_id_str || root.install_id)
  if (!validID(did) || !validID(iid) || !/[1-9]/.test(did) || !/[1-9]/.test(iid)) {
    raise('DEVICE_REGISTER_INVALID')
  }
  const egdi = root.klink_egdi || (root.data && root.data.klink_egdi)
  const identity: OfficialIdentity = {
    deviceID: did,
    installID: iid,
    cdid: d.cdid,
    egdi: typeof egdi === 'string' && egdi.length <= 8192 ? egdi.trim() : '',
  }
  const activate =
    'https://log5-applog-lf.fqnovel.com/service/2/app_alert_check/?aid=8662&app_name=novelread&channel=update_64' +
    '&device_id=' + did + '&iid=' + iid + '&device_platform=android&os=android&version_code=73932&version_name=7.3.9.32&_rticket=' + Date.now()
  // Activation is best effort and bounded inside the existing episode budget.
  try {
    await http('GET', activate, { 'User-Agent': REGISTER_UA, Accept: 'application/json' }, null, 3000)
  } catch {
    // best effort only
  }
  return identity
}

export async function register(http: HttpFn): Promise<OfficialIdentity> {
  try {
    return await registerOnce(http, '')
  } catch (error) {
    // A host cookie jar may still carry an old anonymous install_id cookie.
    // The registration endpoint then answers with zero IDs; retrying with a
    // fresh iid query value registers a new anonymous device without clearing
    // the user's login cookies.
    const code = (error as ProtocolFailure | null)?.code
    if (code !== 'DEVICE_REGISTER_INVALID') throw error
    return registerOnce(http, '&iid=' + freshInstallSeed())
  }
}

export function query(d: Partial<OfficialIdentity>): V5Values {
  const q: V5Values = {
    device_platform: 'android',
    os: 'android',
    ssmix: 'a',
    cdid: d.cdid || '',
    channel: 'vivo_8662_64',
    aid: '8662',
    app_name: 'novelread',
    version_code: '74332',
    version_name: '7.4.3.32',
    manifest_version_code: '74332',
    update_version_code: '74332',
    resolution: '1920*1080',
    dpi: '280',
    device_type: 'PGT-AN10',
    device_brand: 'HONOR',
    language: 'zh',
    os_api: '31',
    os_version: '12',
    ac: 'wifi',
    host_abi: 'arm64-v8a',
    dragon_device_type: 'phone',
    pv_player: '74332',
    compliance_status: '0',
    need_personal_recommend: '1',
    player_so_load: '1',
    is_android_pad_screen: '0',
    rom_version: 'V417IR+release-keys',
    iid: d.installID || '',
    device_id: d.deviceID || '',
  }
  if (d.egdi) q.klink_egdi = d.egdi
  return q
}

export function tab(
  vid: string,
  d: Partial<OfficialIdentity>,
  stamp: number,
): { url: string; headers: Record<string, string> } {
  // video_tab belongs to the player signing family (551 Argus/Ladon); the older
  // V5/Medusa signing is rejected by the upstream with an empty 200 response.
  const khronos = Math.floor(stamp / 1000)
  const values: Record<string, string> = {
    aid: '8662',
    app_name: 'novelread',
    version_code: '74332',
    version_name: '7.4.3.32',
    channel: 'vivo_8662_64',
    device_platform: 'android',
    device_type: 'PGT-AN10',
    os_version: '12',
    update_version_code: '74332',
    iid: d.installID || '',
    cdid: d.cdid || '',
    device_id: d.deviceID || '',
    video_id: String(vid),
    video_id_type: '0',
    device_level: '1',
    need_all_video_definition: '1',
    need_mp4_align: '0',
    use_os_player: '0',
    video_platform: '1024',
    source: '0',
    from_video_id: '',
    ts: String(khronos),
    _rticket: String(stamp),
  }
  const encode = (value: string): string =>
    encodeURIComponent(value).replace(
      /[!'()]/g,
      (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
    )
  const query = Object.keys(values)
    .map((key) => `${encode(key)}=${encode(values[key])}`)
    .join('&')
  const signature = signPlayer({ query, body: null, ts: khronos })
  const headers: Record<string, string> = {
    'User-Agent': TAB_UA,
    Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'x-ss-req-ticket': signature['x-ss-req-ticket'],
    'sdk-version': '2',
    'x-xs-from-web': '0',
    'passport-sdk-version': '5051452',
    'x-ss-dp': '8662',
    'x-khronos': signature['x-khronos'],
    'x-ladon': signature['x-ladon'],
    'x-argus': signature['x-argus'],
    'Content-Type': 'application/json; charset=UTF-8',
  }
  if (signature['x-ss-stub']) headers['x-ss-stub'] = signature['x-ss-stub']
  return { url: `${TAB}?${query}`, headers }
}

export function selfTest(): boolean {
  const rows = vectors as Array<{
    stamp: number
    ts: number
    query: string
    medusa: string
    helios: string
  }>
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const values = query({ deviceID: '123', installID: '456', cdid: 'synthetic', egdi: 'synthetic+egdi' })
    Object.assign(values, {
      video_id: '123',
      video_id_type: '0',
      device_level: '1',
      need_all_video_definition: '1',
      need_mp4_align: '0',
      use_os_player: '0',
      video_platform: '1024',
      source: '0',
      from_video_id: '',
    })
    const tuned = tuneKeys(values, Buffer.alloc(0), row.stamp, Object.keys(values).concat(['_rticket']), true)
    const med = medusa(
      values,
      row.ts,
      tuned.q,
      tuned.m,
      [0x80000000, 0x80000000, 0x80000000],
      { nonce: 'synthetic', started: 1800000000000, now: 1800000000000, launch: 110, pid: 11001 },
      true,
    )
    if (tuned.query !== row.query || med !== row.medusa || helios(row.ts, 0x80000000) !== row.helios) {
      return false
    }
  }
  return rows.length === 4
}

export { protocolDevicePayload }
