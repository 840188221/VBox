// SPDX-License-Identifier: GPL-3.0-only
// Ported from the upstream hongguo playback resolver `mobile-playback-v5` factory.
import { Buffer, gzipSync } from './crypto'
import { sign, signKeys, type V5Values } from './playback-v5-sign'
import type { DeviceIds } from './types'

export const ENDPOINT =
  'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1'
export const ALTERNATE_ENDPOINT =
  'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/player/v1'
export const VIDEO_TAB_ENDPOINT = 'https://api5-normal-sinfonlineb.fqnovel.com'
export const VIDEO_TAB_PATH = '/reading/bookapi/video_tab/multi_video_model/v1/'
export const VIDEO_TAB_UA =
  'com.phoenix.read/73932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)'
export const UA =
  'com.phoenix.read/73932 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)'
export const maxJSON = 2 * 1024 * 1024

export function query(d: DeviceIds): V5Values {
  return {
    aid: '8662',
    app_name: 'novelread',
    version_code: '74332',
    version_name: '7.4.3.32',
    manifest_version_code: '74332',
    channel: 'vivo_8662_64',
    device_platform: 'android',
    device_type: 'PGT-AN10',
    os_version: '12',
    update_version_code: '74332',
    iid: d.installID,
    cdid: d.cdid,
    device_id: d.deviceID,
  }
}

export interface V5BodyRequest {
  url: string
  body: Buffer
  headers: Record<string, string>
}

export function build(
  vid: string,
  contentType: string,
  device: DeviceIds,
  stamp: number,
  alternate?: boolean,
): V5BodyRequest {
  if (!/^[0-9]{1,32}$/.test(vid) || !/^[0-9]{1,16}$/.test(contentType)) {
    throw new Error('invalid playback episode')
  }
  const ids: Record<string, string[]> = {}
  ids[contentType] = [vid]
  const body = gzipSync(
    Buffer.from(
      JSON.stringify({
        biz_param: {
          detail_page_version: 0,
          device_level: 1,
          disable_digg_stat: false,
          disable_video_relate_book: false,
          need_all_video_definition: true,
          need_mp4_align: false,
          use_os_player: false,
          use_server_dns: false,
          video_platform: 1024,
        },
        mixed_video_id_map: ids,
        dr_scene: 'player',
      }),
    ),
  )
  const signed = sign(query(device), body, stamp)
  return {
    url: (alternate ? ALTERNATE_ENDPOINT : ENDPOINT) + '?' + signed.query,
    body,
    headers: Object.assign({}, signed.headers, {
      'User-Agent': UA,
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
    }),
  }
}

export function videoTabRecovery(
  vid: string,
  device: DeviceIds,
  stampInput: number,
): { url: string; headers: Record<string, string> } {
  if (!/^[0-9]{1,32}$/.test(String(vid))) throw new Error('invalid playback episode')
  const stamp = Number(stampInput) || Date.now()
  const values: V5Values = Object.assign({}, query(device), {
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
  const keys = [
    'aid',
    'app_name',
    'version_code',
    'version_name',
    'manifest_version_code',
    'channel',
    'device_platform',
    'device_type',
    'os_version',
    'update_version_code',
    'iid',
    'cdid',
    'device_id',
    'video_id',
    'video_id_type',
    'device_level',
    'need_all_video_definition',
    'need_mp4_align',
    'use_os_player',
    'video_platform',
    'source',
    'from_video_id',
    '_rticket',
  ]
  const signed = signKeys(values, Buffer.alloc(0), stamp, keys)
  const headers: Record<string, string> = Object.assign({}, signed.headers, {
    'User-Agent': VIDEO_TAB_UA,
    Accept: 'application/json; charset=utf-8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  })
  delete headers['X-SS-STUB']
  return { url: VIDEO_TAB_ENDPOINT + VIDEO_TAB_PATH + '?' + signed.query, headers }
}

// Select only the exact requested episode, never the first entry or a direct
// legacy model. The provider checks business status before using this result.
export function normalize(envelope: any, vid: string, contentType: string): any {
  const data = envelope && envelope.data
  const entries = (data && data[contentType]) || data
  const entry = entries && entries[vid]
  const result: Record<string, any> = {}
  if (entry && entry.video_model != null) result[vid] = entry
  return Object.assign({}, envelope, { data: result })
}
