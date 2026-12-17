// SPDX-License-Identifier: GPL-3.0-only
// Orchestration ported from the upstream hongguo playback resolver `resolver` factory.
// All HTTP goes through the injected `HttpFn` (in the plugin, `vbox.net.request`).
import { Buffer, md5, randomBytes } from './crypto'
import * as device from './device-pure'
import { createFailure, type ProtocolFailure } from './errors'
import * as model from './model-pure'
import * as v5 from './mobile-playback-v5'
import * as official from './official-playback'
import * as sign from './passport-sign'
import * as single from './single-playback-profile'
import * as registered from './single-registered-profile'
import type {
  AnonymousDevice,
  HttpFn,
  HttpResult,
  PlaybackOption,
  ResolveInput,
  ResolveResult,
} from './types'

export const playbackUA =
  'com.phoenix.read/71532 (Linux; U; Android 9; SM-N9860; Build/PQ3A.190705.10241111;tt-ok/3.12.13.20)'
export const fallbackUA =
  'com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)'
export const tabEndpoint =
  'https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/'

export const FALLBACK_CODES = [
  'VIDEO_MODEL_EMPTY',
  'VIDEO_MODEL_HTTP',
  'VIDEO_MODEL_MISSING',
  'VIDEO_MODEL_LIST_EMPTY',
  'VIDEO_MODEL_MISMATCH',
  'DEVICE_REGISTER_HTTP',
  'DEVICE_REGISTER_INVALID',
  'RESOLVER_SCRIPT_FAILED',
  'UPSTREAM_TIMEOUT',
]

function raise(stage: string, code: string): never {
  const error = new Error(code) as ProtocolFailure
  error.code = code
  error.stage = stage
  throw error
}

export function fallbackAllowed(error: unknown): boolean {
  if (!error) return true
  const code = (error as ProtocolFailure).code
  return typeof code === 'string' && FALLBACK_CODES.indexOf(code) >= 0
}

function registrationQuery(q: Record<string, unknown>): string {
  function encode(value: unknown): string {
    return encodeURIComponent(String(value))
      .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
      .replace(/%20/g, '+')
  }
  return Object.keys(q)
    .sort()
    .map((key) => encode(key) + '=' + encode(q[key]))
    .join('&')
}

function responseBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data))
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  }
  if (typeof data === 'string') return Buffer.from(data)
  return Buffer.alloc(0)
}

function retryAfterOf(result: HttpResult): number | undefined {
  if (typeof result.retry_after === 'number') return result.retry_after
  const raw = result.headers && (result.headers['retry-after'] || result.headers['Retry-After'])
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export function options(m: Record<string, any>, mode: string): PlaybackOption[] {
  const out: PlaybackOption[] = []
  model.modelRows(m.video_list).forEach((row) => {
    const meta = row.video_meta || {}
    const enc = row.encrypt_info || {}
    const codec = String(row.codec_type || meta.codec_type || '')
    if (model.isByteVC2(codec)) return
    if (mode === 'software' && !/^(h264|avc|avc1)$/i.test(codec)) return
    const backup: any[] = row.backup_url_list || []
    const raw = String(row.main_url || row.backup_url || backup[0] || '')
    const url = model.modelURL(raw, m)
    if (!/^https:\/\//i.test(url)) return
    let key: Buffer | null = null
    const spade = enc.spade_a || row.spade_a
    if (spade) {
      try {
        key = model.decodeSpade(String(spade))
      } catch {
        return
      }
    }
    if (!key && (row.encrypt === true || meta.encrypt === true)) return
    let width = Number(row.vwidth || row.width || meta.vwidth || meta.width) || 0
    let height = Number(row.vheight || row.height || meta.vheight || meta.height) || 0
    const definition = String(row.quality_desc || row.definition || meta.definition || '').match(
      /(\d{3,4})/,
    )
    if (definition) height = Number(definition[1])
    width = Math.floor(width)
    height = Math.floor(height)
    out.push({
      URL: url,
      Key: key ? key.toString('base64') : null,
      Codec: codec,
      Width: width,
      Height: height,
      Quality: height > 0 ? height + 'P' : '',
      Duration: Math.floor(Number(m.video_duration) || 0),
    })
  })
  return out
}

export interface Resolver {
  resolve(input: ResolveInput): Promise<ResolveResult>
  reset(): void
  readonly hasIdentity: boolean
}

export function createResolver(http: HttpFn): Resolver {
  let tabIdentity: official.OfficialIdentity | null = null
  let v5Identity: AnonymousDevice | null = null
  let singleIdentity: registered.RegisteredIdentity | null = null
  let singleRefreshAfter = 0
  let providerDeadline = 0
  let queue: Promise<unknown> = Promise.resolve()

  async function rhttp(
    method: string,
    url: string,
    headers: Record<string, string>,
    body?: Uint8Array | null,
    timeout?: number,
  ): Promise<HttpResult> {
    const remaining = Math.min(
      timeout || 8000,
      providerDeadline ? providerDeadline - Date.now() : 8000,
    )
    if (remaining <= 0) raise('resolver_js', 'UPSTREAM_TIMEOUT')
    const timeoutMs = Math.min(60000, Math.max(100, Math.floor(remaining)))
    let raw: HttpResult
    try {
      raw = await http(method, url, headers, body || Buffer.alloc(0), timeoutMs)
    } catch (error) {
      const code = error && (error as ProtocolFailure).code
      if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)) throw error
      const name = String((error && (error as Error).name) || '')
      const msg = String((error && (error as Error).message) || '')
      const isTimeout = code === 'UPSTREAM_TIMEOUT' || /timeout|timed out|E_TIMEOUT/i.test(name + ' ' + msg)
      const wrapped = createFailure(
        isTimeout ? 'UPSTREAM_TIMEOUT' : 'RESOLVER_SCRIPT_FAILED',
        isTimeout ? 'UPSTREAM_TIMEOUT' : 'RESOLVER_SCRIPT_FAILED',
      )
      wrapped.stage = 'resolver_js'
      throw wrapped
    }
    const headersMap: Record<string, string> = {}
    const rawHeaders = (raw && raw.headers) || {}
    Object.keys(rawHeaders).forEach((key) => {
      headersMap[key.toLowerCase()] = String(rawHeaders[key])
    })
    const result: HttpResult = {
      status: Number(raw.status) || 0,
      body: responseBuffer(raw.body),
      headers: headersMap,
      cookies: (raw && raw.cookies) || {},
      retry_after: retryAfterOf(raw),
      location: (raw && raw.location) || headersMap['location'] || '',
    }
    return result
  }

  async function register(profile?: typeof single): Promise<AnonymousDevice> {
    const d = device.device()
    const stamp = Date.now()
    const ts = Math.floor(stamp / 1000)
    let plain = device.protocolDevicePayload(d, stamp)
    if (profile) plain = profile.payload(plain, d, stamp)
    const body = device.ttEncrypt(plain, randomBytes(32))
    const baseQuery: Record<string, unknown> = profile
      ? profile.query({ cdid: d.cdid, openudid: d.openudid })
      : device.appQuery({ device: d })
    delete baseQuery.device_id
    delete baseQuery.iid
    baseQuery.tt_data = 'a'
    baseQuery.ts = String(ts)
    baseQuery._rticket = String(stamp)
    baseQuery.package = 'com.phoenix.read'
    const query = registrationQuery(baseQuery)
    const headers: Record<string, string> = {
      'User-Agent': profile ? profile.ua : device.UA,
      'Content-Type': 'application/octet-stream;tt-data=a',
      Accept: 'application/json; charset=utf-8,application/x-protobuf',
      'Content-Encoding': 'gzip',
      'X-Tt-Request-Tag': 't=0;n=1',
      'Log-Encode-Type': 'gzip',
      Lc: '102',
      'Sdk-Version': '2',
      'Passport-Sdk-Version': '60755',
      'Passport-Sdk-Settings': 'device_transfer_s_0,device_transfer_ab_1',
      'X-SS-DP': '8662',
      'X-Vc-Bdturing-Sdk-Version': '4.0.3.cn',
      'X-Tt-Store-Region': 'cn',
      'X-Tt-Store-Region-Src': 'did',
      'X-Khronos': String(ts),
      'X-Argus': device.le32(ts).toString('base64'),
      'X-SS-Req-Ticket': String(stamp),
      'X-SS-STUB': md5(body).toString('hex'),
      'X-Gorgon': sign.gorgon(query, body, ts, randomBytes(2).readUInt16LE(0)),
    }
    const response = await rhttp(
      'POST',
      (profile ? profile.deviceBase : 'https://log.snssdk.com') +
        '/service/2/device_register/?' +
        query,
      headers,
      body,
    )
    if (response.status !== 200) raise('device_register', 'DEVICE_REGISTER_HTTP')
    let bytes = response.body
    if (device.hasTTMagic(bytes)) bytes = device.ttDecrypt(bytes)
    const root = device.parseExactJSON(bytes.toString('utf8'))
    const did = device.str(root.device_id_str || root.device_id)
    const iid = device.str(root.install_id_str || root.install_id)
    if (
      !device.validID(did) ||
      !device.validID(iid) ||
      !/[1-9]/.test(did) ||
      !/[1-9]/.test(iid)
    ) {
      raise('device_register', 'DEVICE_REGISTER_INVALID')
    }
    const cookies: Record<string, string> = Object.assign({}, response.cookies || {}, {
      install_id: iid,
    })
    return { deviceID: did, installID: iid, cdid: d.cdid, openudid: d.openudid, cookies }
  }

  async function fallback(raw: string, hops?: number): Promise<Record<string, any>> {
    const r = await rhttp('GET', raw, {
      'User-Agent': fallbackUA,
      Accept: 'application/json; charset=utf-8,application/x-protobuf',
    })
    if ([301, 302, 303, 307, 308].indexOf(r.status) >= 0) {
      if ((hops || 0) >= 3 || !/^https:\/\//.test(r.location || '')) {
        raise('fallback_api', 'FALLBACK_API_REDIRECT')
      }
      return fallback(r.location as string, (hops || 0) + 1)
    }
    if (r.status !== 200) raise('fallback_api', 'FALLBACK_API_HTTP')
    const root = model.parseExactJSON(r.body.toString('utf8'))
    const rootCode = model.businessCode(root)
    if (rootCode && rootCode !== '0') raise('fallback_api', 'FALLBACK_API_BUSINESS')
    const info = root.video_info
    if (!info || typeof info !== 'object') raise('fallback_api', 'FALLBACK_API_INVALID')
    const infoCode = model.businessCode(info)
    if (infoCode && infoCode !== '0') raise('fallback_api', 'FALLBACK_API_BUSINESS')
    if (!info.data || typeof info.data !== 'object') raise('fallback_api', 'FALLBACK_API_INVALID')
    return info.data
  }

  async function compatible(m: Record<string, any>, mode: string): Promise<Record<string, any>> {
    if (model.modelRows(m.video_list).length && !model.onlyByteVC2(m)) return m
    const raw = model.fallbackAPI(m.fallback_api)
    if (!raw) return m
    let original: Record<string, any>
    try {
      original = await fallback(raw)
    } catch (e) {
      if (model.onlyByteVC2(m) && (e as ProtocolFailure).code !== 'FALLBACK_API_BUSINESS') {
        return m
      }
      throw e
    }
    if (!model.sameFallbackVideo(m, original)) {
      if (model.onlyByteVC2(m)) return m
      raise('fallback_api', 'FALLBACK_API_MISMATCH')
    }
    if (!model.onlyByteVC2(original)) return original
    const codecs = ['codec_type=1', 'codec_type=0&force_codec=h264', 'codec_type=3']
    async function next(i: number): Promise<Record<string, any>> {
      if (i >= codecs.length) return original
      try {
        const candidate = await fallback(model.fallbackCodecURL(raw, codecs[i]))
        if (
          model.sameFallbackVideo(m, candidate) &&
          model.sameFallbackVideo(original, candidate) &&
          options(candidate, mode).length
        ) {
          return candidate
        }
        return next(i + 1)
      } catch (e) {
        if ((e as ProtocolFailure).code === 'FALLBACK_API_BUSINESS') throw e
        return next(i + 1)
      }
    }
    return next(0)
  }

  function responseRoot(r: HttpResult, stage: string): any {
    if (r.status !== 200) raise(stage, 'VIDEO_MODEL_HTTP')
    if (!r.body.toString('utf8').trim()) {
      const error = new Error('empty') as ProtocolFailure
      error.code = 'VIDEO_MODEL_EMPTY'
      error.stage = stage
      error.retry_after = r.retry_after
      throw error
    }
    const root = model.parseExactJSON(r.body.toString('utf8'))
    const code = model.businessCode(root)
    if (code && code !== '0') raise(stage, 'VIDEO_MODEL_BUSINESS')
    return root
  }

  async function modelOptions(
    input: any,
    request: NormalizedRequest,
    stage: string,
  ): Promise<PlaybackOption[]> {
    let m = input
    if (typeof m === 'string') {
      try {
        m = model.parseExactJSON(m)
      } catch {
        m = model.parseExactJSON(Buffer.from(m, 'base64').toString('utf8'))
      }
    }
    if (!m || typeof m !== 'object') raise(stage, 'VIDEO_MODEL_MISSING')
    m = await compatible(m, request.codec_mode)
    const out = options(m, request.codec_mode)
    if (!out.length) raise(stage, 'VIDEO_MODEL_LIST_EMPTY')
    return out
  }

  async function envelopeOptions(
    root: any,
    request: NormalizedRequest,
    stage: string,
    kind: 'tab' | 'v5' | 'legacy' | 'single',
  ): Promise<PlaybackOption[]> {
    const data = root.data || {}
    let entry: any
    if (kind === 'tab') {
      const env = model.videoTabEnvelopeExact(request.vid, root)
      if (env) entry = env.data[request.vid]
    } else if (kind === 'v5') {
      entry = (data[request.content_type] || data)[request.vid]
    } else {
      entry = data[request.vid] || data
    }
    let m = entry && entry.video_model
    if (m == null && kind === 'single' && (data.video_list || data.fallback_api)) m = data
    return modelOptions(m, request, stage)
  }

  async function videoTab(request: NormalizedRequest): Promise<PlaybackOption[]> {
    const d = tabIdentity
      ? tabIdentity
      : await official.register(rhttp).then((identity) => {
          tabIdentity = identity
          return identity
        })
    const built = official.tab(request.vid, d, Date.now())
    const r = await rhttp('GET', built.url, built.headers)
    if (r.status === 401 || r.status === 403 || (r.status === 200 && !r.body.length)) {
      tabIdentity = null
    }
    return envelopeOptions(responseRoot(r, 'video_tab'), request, 'video_tab', 'tab')
  }

  function v5Request(
    request: NormalizedRequest,
    d: AnonymousDevice,
    alternate: boolean,
  ): Promise<PlaybackOption[]> {
    const built = v5.build(request.vid, request.content_type, d, Date.now(), alternate)
    return rhttp('POST', built.url, built.headers, built.body).then((r) =>
      envelopeOptions(responseRoot(r, 'multi_video_model'), request, 'multi_video_model', 'v5'),
    )
  }

  async function mobileV5(request: NormalizedRequest): Promise<PlaybackOption[]> {
    const d = v5Identity
      ? v5Identity
      : await register().then((identity) => {
          v5Identity = identity
          return identity
        })
    try {
      return await v5Request(request, d, false)
    } catch (e) {
      const pe = e as ProtocolFailure
      if (pe.code !== 'VIDEO_MODEL_EMPTY' || pe.retry_after) throw e
    }
    try {
      return await v5Request(request, d, true)
    } catch (alt) {
      const pa = alt as ProtocolFailure
      if (pa.code !== 'VIDEO_MODEL_EMPTY' || pa.retry_after) throw alt
    }
    const built = v5.videoTabRecovery(request.vid, d, Date.now())
    const r = await rhttp('GET', built.url, built.headers)
    return envelopeOptions(responseRoot(r, 'video_tab'), request, 'video_tab', 'tab')
  }

  async function legacy(request: NormalizedRequest): Promise<PlaybackOption[]> {
    const hosts = ['https://api5-normal-sinfonlineb.fqnovel.com', 'https://api5-normal-hl.fqnovel.com']
    async function round(roundIndex: number): Promise<PlaybackOption[]> {
      try {
        const d = await register()
        async function host(n: number): Promise<PlaybackOption[]> {
          const stamp = Date.now()
          const q = model.playbackQuery(d, stamp)
          const ids: Record<string, string[]> = {}
          ids[request.content_type] = [request.vid]
          const body = Buffer.from(
            JSON.stringify({
              biz_param: {
                detail_page_version: 0,
                device_level: 3,
                disable_digg_stat: false,
                need_all_video_definition: true,
                need_mp4_align: false,
                use_os_player: false,
                use_server_dns: false,
                video_platform: 1024,
              },
              mixed_video_id_map: ids,
            }),
          )
          const signed = sign.signPlayback(q, body, stamp, d.deviceID)
          const headers: Record<string, string> = Object.assign({}, signed.headers, {
            'User-Agent': playbackUA,
            Accept: 'application/json; charset=utf-8,application/x-protobuf',
            'Content-Type': 'application/json; charset=UTF-8',
            'Passport-Sdk-Version': '50561',
            'X-Tt-Request-Tag': 't=0;n=0',
            'X-Vc-Bdturing-Sdk-Version': '3.7.2.cn',
          })
          try {
            const r = await rhttp(
              'POST',
              hosts[n] + '/novel/player/multi_video_model/v1/?' + signed.query,
              headers,
              body,
            )
            return envelopeOptions(
              responseRoot(r, 'multi_video_model'),
              request,
              'multi_video_model',
              'legacy',
            )
          } catch (e) {
            if ((e as ProtocolFailure).code !== 'VIDEO_MODEL_EMPTY') throw e
            if (n === 0) return host(1)
            throw e
          }
        }
        return await host(0)
      } catch (e) {
        if ((e as ProtocolFailure).code === 'VIDEO_MODEL_EMPTY' && roundIndex === 0) {
          return round(1)
        }
        throw e
      }
    }
    return round(0)
  }

  function singleRequest(
    request: NormalizedRequest,
    d: registered.RegisteredIdentity,
  ): Promise<PlaybackOption[]> {
    const stamp = Date.now()
    const body = Buffer.from(
      JSON.stringify({
        video_id: request.vid,
        content_type: 1,
        biz_param: { need_all_video_definition: true, video_platform: 3 },
      }),
    )
    const signed = sign.signSingleRegistered(registered.query(d), body, stamp)
    const headers: Record<string, string> = Object.assign({}, signed.headers, {
      'User-Agent': registered.ua,
      'Content-Type': 'application/json; charset=utf-8',
      Accept: 'application/json',
      'X-XS-From-Web': '0',
      'Sdk-Version': '2',
    })
    return rhttp('POST', registered.endpoint + '?' + signed.query, headers, body).then((r) =>
      envelopeOptions(responseRoot(r, 'video_model'), request, 'video_model', 'single'),
    )
  }

  async function registeredSingle(request: NormalizedRequest): Promise<PlaybackOption[]> {
    async function newIdentity(): Promise<registered.RegisteredIdentity> {
      const d = await registered.register(rhttp)
      singleIdentity = d
      return d
    }
    const d = singleIdentity ? singleIdentity : await newIdentity()
    try {
      return await singleRequest(request, d)
    } catch (e) {
      if ((e as ProtocolFailure).code !== 'VIDEO_MODEL_EMPTY' || Date.now() < singleRefreshAfter) {
        throw e
      }
      singleRefreshAfter = Date.now() + 600000
      const fresh = await newIdentity()
      return singleRequest(request, fresh)
    }
  }

  async function oldSingle(request: NormalizedRequest): Promise<PlaybackOption[]> {
    async function attempt(i: number): Promise<PlaybackOption[]> {
      try {
        const d = await register(single)
        const stamp = Date.now()
        const body = Buffer.from(
          JSON.stringify({
            video_id: request.vid,
            biz_param: { video_id_type: 0, need_all_video_definition: true, video_platform: 3 },
          }),
        )
        const s = sign.signPlayback(single.query(d), body, stamp, d.deviceID)
        // NOTE: the plugin contract forbids the `Cookie` header and the host
        // strips cookies, so this legacy path intentionally sends no Cookie.
        const headers: Record<string, string> = Object.assign({}, s.headers, {
          'User-Agent': single.ua,
          'Content-Type': 'application/json; charset=UTF-8',
          Accept: 'application/json; charset=utf-8,application/x-protobuf',
          'Passport-Sdk-Version': '50561',
          'X-Vc-Bdturing-Sdk-Version': '3.7.2.cn',
          'X-Tt-Request-Tag': 't=0;n=0',
          'X-SS-DP': '8662',
          Lc: '101',
          'X-Reading-Request':
            String(stamp) + '-' + (randomBytes(4).readUInt32LE(0) & 0x7fffffff),
        })
        const r = await rhttp('POST', single.endpoint + '?' + s.query, headers, body)
        return envelopeOptions(responseRoot(r, 'video_model'), request, 'video_model', 'single')
      } catch (e) {
        if (i === 0 && fallbackAllowed(e)) return attempt(1)
        throw e
      }
    }
    return attempt(0)
  }

  function normalize(request: ResolveInput): NormalizedRequest {
    if (!/^[0-9]{1,32}$/.test(request.vid || '')) raise('multi_video_model', 'INVALID_VIDEO_ID')
    const modes: Record<string, string> = {
      '': 'default',
      default: 'default',
      auto: 'auto',
      mpv_auto: 'auto',
      software: 'software',
      mpv_software: 'software',
      standard: 'default',
    }
    const modeInput = request.codec_mode == null ? '' : String(request.codec_mode)
    if (!Object.prototype.hasOwnProperty.call(modes, modeInput)) {
      raise('multi_video_model', 'INVALID_CODEC_MODE')
    }
    const contentType = request.content_type == null || request.content_type === ''
      ? '1004'
      : String(request.content_type)
    if (!/^[0-9]{1,16}$/.test(contentType)) {
      raise('multi_video_model', 'INVALID_CONTENT_TYPE')
    }
    return { vid: request.vid, codec_mode: modes[modeInput], content_type: contentType }
  }

  async function resolveInner(input: ResolveInput): Promise<ResolveResult> {
    try {
      const request = normalize(input || ({} as ResolveInput))
      const paths = [videoTab, mobileV5, legacy, registeredSingle, oldSingle]
      const deadline = Date.now() + 30000
      let groupDeadline = 0
      async function next(i: number): Promise<PlaybackOption[]> {
        if (i === 0) groupDeadline = Date.now() + 8000
        else if (i === 1) groupDeadline = Date.now() + 14000
        else if (i === 3) groupDeadline = Date.now() + 8000
        providerDeadline = Math.min(deadline, groupDeadline || deadline)
        try {
          return await paths[i](request)
        } catch (e) {
          if (i < paths.length - 1 && (i === 0 || fallbackAllowed(e))) return next(i + 1)
          throw e
        }
      }
      const out = await next(0)
      return { options: out }
    } catch (e) {
      const pe = (e || {}) as ProtocolFailure
      const code = pe.code && /^[A-Z0-9_]{1,64}$/.test(pe.code) ? pe.code : 'RESOLVER_SCRIPT_FAILED'
      const stage = pe.stage && /^[a-z_]{1,40}$/.test(pe.stage) ? pe.stage : 'resolver_js'
      return { error_code: code, error_stage: stage }
    }
  }

  return {
    resolve(input: ResolveInput): Promise<ResolveResult> {
      const run = queue.then(
        () => resolveInner(input),
        () => resolveInner(input),
      )
      queue = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    },
    reset(): void {
      tabIdentity = null
      v5Identity = null
      singleIdentity = null
      singleRefreshAfter = 0
    },
    get hasIdentity(): boolean {
      return !!(tabIdentity || v5Identity || singleIdentity)
    },
  }
}

interface NormalizedRequest {
  vid: string
  codec_mode: string
  content_type: string
}
