// Protocol regression tests. Runs in Node via `npm test` (tsx).
// Live network is NOT exercised here; see tests/live-probe.ts (opt-in).
import assert from 'node:assert/strict'
import { createHash, createCipheriv, randomBytes as nodeRandomBytes } from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Buffer } from 'buffer'

import {
  aesCbcDecryptNoPad,
  aesCbcEncryptNoPad,
  gzipSync,
  gunzipSync,
  md5,
  randomBytes,
  sha512,
} from '../src/protocol/crypto'
import { sm3, signPlayback, signSingleRegistered, helios as passportHelios, playbackArgus, playbackLadon } from '../src/protocol/passport-sign'
import * as v5 from '../src/protocol/playback-v5-sign'
import * as official from '../src/protocol/official-playback'
import { signPlayer } from '../src/protocol/player-sign'
import * as model from '../src/protocol/model-pure'
import * as device from '../src/protocol/device-pure'
import * as mobileV5 from '../src/protocol/mobile-playback-v5'
import { createResolver, options as modelOptions, fallbackAllowed } from '../src/protocol/resolver'
import type { HttpFn, HttpResult } from '../src/protocol/types'
import { installNodeHostCrypto } from './node-host-crypto'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
const goldens = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'goldens.json'), 'utf8'))
const here2 = path.join(here, '..', 'src', 'protocol', 'official-signing-vectors.json')
const officialVectors = JSON.parse(fs.readFileSync(here2, 'utf8'))

let passed = 0
function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++
      console.log('  ok  ' + name)
    })
    .catch((error) => {
      console.error('FAIL  ' + name)
      throw error
    })
}

function deterministicRandom(initial: number) {
  let state = initial
  const random = (n: number): Buffer => {
    const b = Buffer.alloc(n)
    for (let i = 0; i < n; i++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      b[i] = (state >>> 16) & 255
    }
    return b
  }
  return { random, next: () => random }
}

let spadeCounter = 0
function encodeSpade(keyHex: string, tag = 'app_v1'): string {
  const keyLength = (spadeCounter++ % 30) + 1
  const keyText = keyHex.slice(0, 32)
  const length = keyLength + 33
  const decoded = Buffer.alloc(length)
  decoded[0] = keyLength < 10 ? 48 + keyLength : 97 + (keyLength - 10)
  decoded.write(keyText, 1, 32, 'ascii')
  const raw = Buffer.alloc(1 + length + tag.length)
  const previous = [250, 85]
  for (let i = 0; i < length; i++) {
    const current = ((decoded[i] + 21 + model.bitCount(i)) & 255) ^ previous[i % 2]
    raw[i + 1] = current
    previous[i % 2] = current
  }
  raw[0] = (48 + tag.length) ^ raw[1] ^ raw[2]
  const seed = raw[length - 1] ^ raw[length]
  for (let i = 0; i < tag.length; i++) raw[length + 1 + i] = tag.charCodeAt(i) ^ seed
  return raw.toString('base64')
}

function makeModel() {
  const keyHex = '00112233445566778899aabbccddeeff'
  const key = Buffer.from(keyHex, 'hex')
  const spade = encodeSpade(keyHex)
  const url = 'https://v5-se-ex-mc-reading-video.qznovelvod.com/video/abc.mp4?sign=1'
  return {
    keyHex,
    model: {
      video_id: '7698308076092279832',
      video_duration: 95.4,
      video_list: [
        {
          codec_type: 'h264',
          main_url: url,
          vwidth: 1920,
          vheight: 1080,
          quality_desc: '1080P',
          encrypt: true,
          encrypt_info: { spade_a: spade },
        },
        {
          codec_type: 'bytevc2',
          main_url: 'https://v5-se-ex-mc-reading-video.qznovelvod.com/video/bvc2.mp4',
          vwidth: 1080,
          vheight: 1920,
          quality_desc: '1080P',
        },
        {
          codec_type: 'h265',
          main_url: 'https://v5-se-ex-mc-reading-video.qznovelvod.com/video/h265.mp4',
          vwidth: 1280,
          vheight: 720,
          quality_desc: '720P',
          encrypt: true,
        },
        {
          codec_type: 'h264',
          backup_url: url,
          encrypt_info: { spade_a: spade },
          downgrade: true,
        },
        {
          codec_type: 'h265',
          backup_url: 'https://v5-se-ex-mc-reading-video.qznovelvod.com/video/h265-2.mp4',
          vwidth: 1280,
          vheight: 720,
          encrypt_info: { spade_a: spade },
        },
      ],
    },
  }
}

function mockHttp(handler: (method: string, url: string, headers: Record<string, string>, body: Buffer) => { status?: number; body?: Buffer | string; headers?: Record<string, string> }) {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body: Buffer }> = []
  const http: HttpFn = async (method, url, headers, body, timeoutMs) => {
    const buf = body ? Buffer.from(body) : Buffer.alloc(0)
    calls.push({ method, url, headers: { ...headers }, body: buf })
    assert.ok(timeoutMs && timeoutMs >= 100 && timeoutMs <= 60000, 'timeout within host clamp')
    const r = handler(method, url, headers, buf)
    const out: HttpResult = {
      status: r.status == null ? 200 : r.status,
      body: typeof r.body === 'string' ? Buffer.from(r.body) : r.body || Buffer.alloc(0),
      headers: r.headers || {},
      cookies: {},
    }
    if (r.headers && r.headers['retry-after']) out.retry_after = Number(r.headers['retry-after'])
    return out
  }
  return { http, calls }
}

async function main() {
  console.log('primitives')
  await test('md5 / sha512 match RFC vectors and node:crypto', () => {
    assert.equal(md5(Buffer.alloc(0)).toString('hex'), 'd41d8cd98f00b204e9800998ecf8427e')
    assert.equal(md5(Buffer.from('abc')).toString('hex'), '900150983cd24fb0d6963f7d28e17f72')
    assert.equal(
      sha512(Buffer.from('abc')).toString('hex'),
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    )
    for (let i = 0; i < 5; i++) {
      const sample = nodeRandomBytes(1 + i * 37)
      assert.equal(md5(sample).toString('hex'), createHash('md5').update(sample).digest('hex'))
      assert.equal(sha512(sample).toString('hex'), createHash('sha512').update(sample).digest('hex'))
    }
  })

  await test('SM3 matches known vector', () => {
    assert.equal(
      sm3(Buffer.from('abc')).toString('hex'),
      '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0',
    )
    assert.equal(
      sm3(Buffer.alloc(0)).toString('hex'),
      '1ab21d8355cfa17f8e61194831e81a8f22bec8c728fefb747ed035eb5082aa2b',
    )
  })

  await test('AES-128-CBC no-pad matches node:crypto and round-trips', () => {
    const key = nodeRandomBytes(16)
    const iv = nodeRandomBytes(16)
    const data = nodeRandomBytes(64)
    const enc = aesCbcEncryptNoPad(key, iv, data)
    const c = createCipheriv('aes-128-cbc', key, iv)
    c.setAutoPadding(false)
    const nodeEnc = Buffer.concat([c.update(data), c.final()])
    assert.ok(enc.equals(nodeEnc))
    assert.ok(aesCbcDecryptNoPad(key, iv, enc).equals(data))
  })

  await test('gzip / gunzip round-trip and randomBytes via WebCrypto', () => {
    const source = Buffer.from('red-fruit short drama '.repeat(200))
    const gz = gzipSync(source, { level: 9 })
    assert.equal(gz[0], 0x1f)
    assert.equal(gz[1], 0x8b)
    assert.ok(gunzipSync(gz).equals(source))
    const r = randomBytes(32)
    assert.equal(r.length, 32)
    assert.ok(r.some((b) => b !== 0))
  })

  console.log('upstream signing vectors')
  await test('official 4-vector selfTest passes', () => {
    assert.equal(officialVectors.length, 4)
    assert.equal(official.selfTest(), true)
  })

  await test('player 551 signature matches reference vectors', () => {
    const query =
      'aid=8662&device_id=1234567890123456&iid=2234567890123456&version_name=7.4.3.32&ts=1700000000&_rticket=1700000000000'
    const noBody = signPlayer({
      query,
      body: null,
      ts: 1700000000,
      randField: 123456789,
      ladonRandom: Buffer.from('01020304', 'hex'),
    })
    assert.deepEqual(noBody, {
      'x-ss-req-ticket': '1700000000000',
      'x-khronos': '1700000000',
      'x-ladon': 'AQIDBHgyNZz5g2RmlVaZawPQI2nF8APHUjBLe2ja98bNrRn+',
      'x-argus':
        '8oGwZRLe2V38m+1gfqIeLa2MoV9ZBWosW5Y0NXKHAB2aEX8Sy3XkKahnaeRieievkKI6oGhGS7kQIYG2iFzLdo/ynkKI6ZBEBNV8KXE6QUERUX+ab572mI99FjUPsQ3zFz0ivQ/YppX+YDOhdWtepA1Tba0E0PZj1suDHNhFcVc5zHj3TbtsumX9mk8VwbWmmP0baUGp1EaHgGmrH8yPaMlg3WEuizchiva6LgFQPJ7uZNjKF9IB9iUQBCUDOiu1LTOBiEJhw6nOY1QSSgPoCJaM',
    })
    const withBody = signPlayer({
      query,
      body: Buffer.from('{"video_id":"7698308076092279832"}'),
      ts: 1700000000,
      randField: 123456789,
      ladonRandom: Buffer.from('01020304', 'hex'),
    })
    assert.equal(withBody['x-ss-stub'], '6cdbd6a4251b8e8631897bb9f6a55ebc')
    assert.equal(
      withBody['x-argus'],
      '8oGwZRLe2V38m+1gfqIeLa2MoV9ZBWosW5Y0NXKHAB2aEX8Sy3XkKahnaeRieievkKI6oGhGS7kQIYG2iFzLdo/yWrZIk7aGeFw+y+F5QX+K2l4QWfKFejgd/L/FMwX9WsYGIliuSsTiRBSQp/p9bb3A1ObgOV/8qe9AukDkt/lBxZ5MBe/OdIfyP2DzJNf9wrXBPb5q57DU8Dc9ddYANViuRIBubHULXaqNE/g0/qtElKEcFjoBIWx11B6/gYaNL9zVvM6FTGF8ffDrhnc2E9pA',
    )
  })

  await test('official register retries once with fresh iid on stale-cookie zero response', async () => {
    const urls: string[] = []
    let attempt = 0
    const http: HttpFn = async (method, url) => {
      if (url.includes('app_alert_check')) return { status: 200, body: Buffer.from('{}'), headers: {}, cookies: {} }
      assert.equal(method, 'POST')
      urls.push(url)
      attempt++
      if (attempt === 1) {
        return {
          status: 200,
          body: Buffer.from(
            JSON.stringify({ device_id: 0, install_id: 0, device_id_str: '0', install_id_str: '0' }),
          ),
          headers: {},
          cookies: {},
        }
      }
      return {
        status: 200,
        body: Buffer.from(
          JSON.stringify({
            device_id_str: '9000000000000001',
            install_id_str: '9000000000000002',
            klink_egdi: 'egdi-retry',
          }),
        ),
        headers: {},
        cookies: {},
      }
    }
    const id = await official.register(http)
    assert.equal(id.deviceID, '9000000000000001')
    assert.equal(id.installID, '9000000000000002')
    assert.equal(id.egdi, 'egdi-retry')
    assert.equal(urls.length, 2)
    assert.equal(new URL(urls[0]).searchParams.get('iid'), null)
    assert.match(new URL(urls[1]).searchParams.get('iid') || '', /^1[0-9]{15}$/)
  })

  await test('v5 golden rows match upstream bundle', () => {
    assert.equal(goldens.v5rows.length, 3)
    const base = mobileV5.query({ deviceID: '123', installID: '456', cdid: 'synthetic' })
    for (const row of goldens.v5rows) {
      const values = { ...base }
      const body = Buffer.from(row.body, 'hex')
      const tuned = v5.tune(values, body, row.ts * 1000)
      const med = v5.medusa(
        values,
        row.ts,
        tuned.q,
        tuned.m,
        [0x80000000, 0x80000000, 0x80000000],
        { nonce: 'synthetic', started: 1800000000000 },
      )
      assert.equal(tuned.query, row.query)
      assert.equal(med, row.medusa)
      assert.equal(v5.helios(row.ts, 0x80000000), row.helios)
    }
  })

  await test('signPlayback golden (query + all headers) matches', () => {
    const bodyText = JSON.stringify({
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
      mixed_video_id_map: { '1004': ['7698308076092279832'] },
    })
    const deviceIds = {
      deviceID: '1234567890123456',
      installID: '6543210987654321',
      cdid: 'synthetic-cdid',
      openudid: 'deadbeefdeadbeef',
    }
    const stamp = 1800000123456
    const pbValues: Record<string, string> = {
      _rticket: String(stamp),
      ac: 'wifi',
      aid: '8662',
      app_name: 'novelread',
      channel: 'update_64',
      cdid: deviceIds.cdid,
      compliance_status: '0',
      device_brand: 'Redmi',
      device_id: deviceIds.deviceID,
      device_platform: 'android',
      device_type: '25053RT47C',
      dpi: '520',
      dragon_device_type: 'phone',
      host_abi: 'arm64-v8a',
      iid: deviceIds.installID,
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
    const rng = deterministicRandom(12345)
    const out = signPlayback({ ...pbValues }, Buffer.from(bodyText), stamp, deviceIds.deviceID, rng.random)
    assert.equal(out.query, goldens.signPlayback.query)
    assert.deepEqual(out.headers, goldens.signPlayback.headers)
    assert.equal(out.headers['X-Medusa'], undefined)
  })

  await test('signSingleRegistered golden matches', () => {
    const srQuery: Record<string, string> = {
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
      device_id: '1234567890123456',
      iid: '6543210987654321',
    }
    const srBody = JSON.stringify({
      video_id: '7698308076092279832',
      content_type: 1,
      biz_param: { need_all_video_definition: true, video_platform: 3 },
    })
    const rng = deterministicRandom(987654)
    const out = signSingleRegistered({ ...srQuery }, Buffer.from(srBody), 1800000222333, rng.random)
    assert.equal(out.query, goldens.signSingleRegistered.query)
    assert.deepEqual(out.headers, goldens.signSingleRegistered.headers)
  })

  await test('passport helpers deterministic shape', () => {
    const argus = playbackArgus('aid=8662&device_id=1', Buffer.alloc(0), 1800000000, 42)
    assert.ok(argus.length > 20)
    const ladon = playbackLadon(1800000000, '1967', 42)
    assert.ok(ladon.length > 20)
    assert.equal(typeof passportHelios(1800000000, 42), 'string')
  })

  console.log('device seal')
  await test('ttDecrypt opens golden Node ciphertext', () => {
    const out = device.ttDecrypt(Buffer.from(goldens.ttCipherB64, 'base64'))
    assert.equal(out.toString('utf8'), goldens.ttPayload)
  })

  await test('ttEncrypt -> ttDecrypt round-trips and parseExactJSON preserves big IDs', () => {
    const seed = Buffer.alloc(32, 0x5a)
    const plain = Buffer.from(
      '{"magic_tag":"ss_app_log","device_id":1234567890123456789,"nested":"\\"1234567890123456\\"","install_id":9876543210987654321}',
    )
    const sealed = device.ttEncrypt(plain, seed)
    assert.equal(Buffer.from(sealed.subarray(0, 6)).toString('hex'), '746305100000')
    const opened = device.ttDecrypt(sealed)
    assert.equal(opened.toString(), plain.toString())
    const parsed = device.parseExactJSON(opened.toString('utf8'))
    assert.equal(parsed.device_id, '1234567890123456789')
    assert.equal(parsed.install_id, '9876543210987654321')
    assert.equal(parsed.nested, '"1234567890123456"')
    assert.throws(() => device.ttDecrypt(Buffer.alloc(10)), /设备注册响应无效/)
    assert.equal(device.validID('12a'), false)
    assert.equal(device.validID(' 123 '), true)
    assert.match(device.uuid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  console.log('model parsing')
  await test('spade_a encode/decode round-trip and rejects unsupported tags', () => {
    const keyHex = '00112233445566778899aabbccddeeff'
    for (let i = 0; i < 4; i++) {
      const spade = encodeSpade(keyHex)
      assert.equal(model.decodeSpade(spade).toString('hex'), keyHex)
    }
    const badTag = encodeSpade(keyHex, 'app_v2')
    assert.throws(() => model.decodeSpade(badTag), /spade_a 格式不支持/)
    assert.throws(() => model.decodeSpade(''), /spade_a 无效/)
  })

  await test('modelURL handles plain, base64 and key_seed AES payloads', () => {
    const plain = 'https://v5-se-ex-mc-reading-video.qznovelvod.com/v.mp4?x=1'
    assert.equal(model.modelURL(plain, {}), plain)
    assert.equal(model.modelURL(Buffer.from(plain).toString('base64'), {}), plain)
    const seed = nodeRandomBytes(32)
    const key = device.deviceKey(seed)
    const rawUrl = 'https://v5-se-ex-mc-reading-video.qznovelvod.com/enc.mp4'
    const padded = rawUrl + '\0'.repeat((16 - (rawUrl.length % 16)) % 16 || 16)
    const encrypted = Buffer.concat([
      Buffer.from([0xa8, 0x00, 0x01, 0x00]),
      aesCbcEncryptNoPad(key.subarray(0, 16), key.subarray(16, 32), Buffer.from(padded)),
    ])
    assert.equal(
      model.modelURL(encrypted.toString('base64'), { key_seed: seed.toString('base64') }),
      rawUrl,
    )
    assert.equal(model.modelURL('not-base64!!', { key_seed: seed.toString('base64') }), '')
    assert.equal(model.modelURL(plain, { key_seed: 'AAAA' }), '')
  })

  await test('fallback helpers', () => {
    const raw = 'https://host/api?a=1&codec_type=0&force_codec=h264&sig=x%2By'
    assert.equal(
      model.fallbackCodecURL(raw, 'codec_type=3'),
      'https://host/api?a=1&sig=x%2By&codec_type=3',
    )
    assert.equal(model.fallbackAPI('https://host/fallback'), 'https://host/fallback')
    assert.equal(model.fallbackAPI('["https://host/first"]'), 'https://host/first')
    assert.equal(model.fallbackAPI({ fallback_api: { fallback_api: 'https://host/nested' } }), 'https://host/nested')
    assert.equal(model.fallbackAPI('[]'), '')
    assert.equal(model.onlyByteVC2({ video_list: [{ codec_type: 'bytevc2' }] }), true)
    assert.equal(model.onlyByteVC2({ video_list: [{ codec_type: 'bytevc2' }, { codec_type: 'h264' }] }), false)
    assert.equal(model.sameFallbackVideo({ video_id: '1', video_duration: 10 }, { video_id: '1', video_duration: 10.2 }), true)
    assert.equal(model.sameFallbackVideo({ video_id: '1', video_duration: 10 }, { video_id: '1', video_duration: 11 }), false)
    assert.equal(model.businessCode({ code: '0', data: { code: 1 } }), '0')
    assert.equal(model.businessCode({ data: { code: 3 } }), '3')
  })

  await test('options extraction filters bytevc2/encrypted rows and resolves spade key', () => {
    const { model: m, keyHex } = makeModel()
    const out = modelOptions(m, 'default')
    assert.equal(out.length, 3)
    assert.equal(out[0].Quality, '1080P')
    assert.equal(out[0].Width, 1920)
    assert.equal(out[0].Height, 1080)
    assert.equal(out[0].Duration, 95)
    assert.equal(out[0].Key, Buffer.from(keyHex, 'hex').toString('base64'))
    assert.equal(out[0].Codec, 'h264')
    assert.equal(out[1].Quality, '')
    assert.equal(out[1].Duration, 95)
    assert.equal(out[2].Quality, '720P')
    assert.equal(out[2].Codec, 'h265')
    const software = modelOptions(m, 'software')
    assert.equal(software.length, 2)
    assert.ok(software.every((o) => /^(h264|avc|avc1)$/i.test(o.Codec)))
    const auto = modelOptions(m, 'auto')
    assert.equal(auto.length, 3)
  })

  await test('videoTabEnvelopeExact and normalize select exact episode', () => {
    const { model: m } = makeModel()
    const root = { data: { video_model_data: { '7698308076092279832': { video_model: JSON.stringify(m) } } } }
    const env = model.videoTabEnvelopeExact('7698308076092279832', root)
    assert.ok(env)
    assert.equal(env.data['7698308076092279832'].video_model.video_duration, 95.4)
    assert.equal(model.videoTabEnvelopeExact('999', root), null)
    const envelope = { code: 0, data: { '1004': { '7698308076092279832': { video_model: m } } } }
    const normalized = mobileV5.normalize(envelope, '7698308076092279832', '1004')
    assert.ok(normalized.data['7698308076092279832'])
    assert.equal(Object.keys(normalized.data).length, 1)
  })

  await test('mobileV5.build produces gzipped signed request', () => {
    const req = mobileV5.build('7698308076092279832', '1004', { deviceID: '1', installID: '2', cdid: 'c' }, 1800000123456, false)
    assert.match(req.url, /^https:\/\/api5-normal-sinfonlineb\.fqnovel\.com\/novel\/player\/multi_video_model\/player\/v1\?/)
    assert.equal(req.headers['Content-Encoding'], 'gzip')
    assert.ok(req.headers['X-Medusa'])
    assert.ok(req.headers['X-Helios'])
    const body = JSON.parse(gunzipSync(req.body).toString('utf8'))
    assert.deepEqual(body.mixed_video_id_map, { '1004': ['7698308076092279832'] })
    assert.equal(req.body[0], 0x1f)
  })

  console.log('resolver orchestration (mock HTTP)')
  await test('validation errors', async () => {
    const { http } = mockHttp(() => ({ body: '{}' }))
    const resolver = createResolver(http)
    assert.deepEqual(await resolver.resolve({ vid: 'abc' }), {
      error_code: 'INVALID_VIDEO_ID',
      error_stage: 'multi_video_model',
    })
    assert.deepEqual(await resolver.resolve({ vid: '123', codec_mode: 'weird' }), {
      error_code: 'INVALID_CODEC_MODE',
      error_stage: 'multi_video_model',
    })
    assert.deepEqual(await resolver.resolve({ vid: '123', content_type: 'x' }), {
      error_code: 'INVALID_CONTENT_TYPE',
      error_stage: 'multi_video_model',
    })
  })

  await test('falls back from empty video_tab to mobileV5 envelope with shared identity', async () => {
    const vendored = makeModel()
    const vid = '7698308076092279832'
    const { http, calls } = mockHttp((method, url, _headers, body) => {
      if (url.includes('log5-applog-lf.fqnovel.com/service/2/device_register/')) {
        return {
          body: JSON.stringify({
            device_id: '1000000000000000001',
            install_id: '2000000000000000002',
            klink_egdi: 'egdi-token',
          }),
        }
      }
      if (url.includes('log5-applog-lf.fqnovel.com/service/2/app_alert_check/')) {
        return { body: '{}' }
      }
      if (url.includes('/reading/bookapi/video_tab/multi_video_model/v1/')) {
        return { body: '' }
      }
      if (url.includes('/novel/player/multi_video_model/player/v1')) {
        assert.equal(method, 'POST')
        const bodyJson = JSON.parse(gunzipSync(body).toString('utf8'))
        assert.deepEqual(bodyJson.mixed_video_id_map, { '1004': [vid] })
        const q = new URL(url).searchParams
        assert.equal(q.get('device_id'), '1000000000000000001')
        assert.equal(q.get('iid'), '2000000000000000002')
        return {
          body: JSON.stringify({
            code: 0,
            data: { '1004': { [vid]: { video_model: JSON.stringify(vendored.model) } } },
          }),
        }
      }
      throw new Error('unexpected URL ' + url)
    })
    const resolver = createResolver(http)
    const result = await resolver.resolve({ vid, codec_mode: 'default', content_type: '' })
    assert.ok('options' in result)
    assert.equal(result.options.length, 3)
    assert.equal(result.options[0].Key, Buffer.from(vendored.keyHex, 'hex').toString('base64'))
    const registerCalls = calls.filter((c) => c.url.includes('/service/2/device_register/'))
    assert.equal(registerCalls.length, 1)
    assert.ok(registerCalls[0].url.startsWith('https://log5-applog-lf.fqnovel.com/'))
    assert.equal(calls.some((c) => c.url.startsWith('https://log.snssdk.com/')), false)
    assert.ok(calls.some((c) => c.url.startsWith('https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1')))
    // No forbidden header is ever set by the plugin.
    for (const call of calls) {
      for (const forbidden of ['cookie', 'host', 'content-length', 'connection', 'proxy-authorization', 'transfer-encoding', 'upgrade']) {
        assert.equal(
          Object.keys(call.headers).some((k) => k.toLowerCase() === forbidden && k.toLowerCase() !== 'content-encoding'),
          false,
          'forbidden header ' + forbidden,
        )
      }
    }
  })

  await test('shared identity option skips registration and uses player-signed video_tab', async () => {
    const vid = '7698308076092279832'
    const vendored = makeModel()
    const calls: Array<{ url: string; headers: Record<string, string> }> = []
    const http: HttpFn = async (_method, url, headers) => {
      calls.push({ url, headers: { ...headers } })
      if (url.includes('/reading/bookapi/video_tab/multi_video_model/v1/')) {
        return {
          status: 200,
          headers: {},
          cookies: {},
          body: Buffer.from(
            JSON.stringify({
              code: 0,
              data: { video_model_data: { [vid]: { video_model: JSON.stringify(vendored.model) } } },
            }),
          ),
        }
      }
      throw new Error('unexpected URL ' + url)
    }
    const identity = {
      deviceID: '1234567890123456',
      installID: '2234567890123456',
      cdid: '11111111-2222-4333-8444-555555555555',
      egdi: 'egdi',
    }
    const resolver = createResolver(http, { identity: async () => identity })
    const result = await resolver.resolve({ vid })
    assert.ok('options' in result)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].url.includes('/reading/bookapi/video_tab/multi_video_model/v1/'))
    assert.equal(new URL(calls[0].url).searchParams.get('device_id'), identity.deviceID)
    assert.equal(new URL(calls[0].url).searchParams.get('iid'), identity.installID)
    assert.ok(calls[0].headers['x-argus'])
    assert.ok(calls[0].headers['x-ladon'])
    assert.ok(calls[0].headers['x-khronos'])
  })

  await test('videoTab recovery path and business code mapping', async () => {
    const vid = '7698308076092279832'
    let v5Hits = 0
    const { http } = mockHttp((_method, url) => {
      if (url.includes('log5-applog-lf.fqnovel.com/service/2/device_register/')) {
        return { body: JSON.stringify({ device_id: '1000000000000000001', install_id: '2000000000000000002' }) }
      }
      if (url.includes('log5-applog-lf.fqnovel.com/service/2/app_alert_check/')) return { body: '{}' }
      if (url.includes('/reading/bookapi/video_tab/multi_video_model/v1/')) {
        // Stage 0 GET returns business error so stage 0 falls back; stage 1 recovery returns empty too.
        return { body: JSON.stringify({ code: 7, data: {} }) }
      }
      if (url.includes('/novel/player/multi_video_model/player/v1')) {
        v5Hits++
        return { body: '' }
      }
      return { status: 500, body: '' }
    })
    const resolver = createResolver(http)
    const result = await resolver.resolve({ vid })
    assert.ok(!('options' in result))
    assert.ok(v5Hits >= 2)
    assert.equal(fallbackAllowed({ code: 'VIDEO_MODEL_EMPTY' }), true)
    assert.equal(fallbackAllowed({ code: 'VIDEO_MODEL_BUSINESS' }), false)
  })

  console.log('\n' + passed + ' tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
