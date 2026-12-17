// SPDX-License-Identifier: GPL-3.0-only
// Playback-only v5 protocol port from N3urda/hongguoTV 18c37c2;
// Signer.kt/AesV3.kt/V5Constants.kt (derived from drpys 22261ad).
import {
  Buffer,
  md5,
  randomBytes,
  random32 as drawRandom32,
  type RandomSource,
} from './crypto'
import { le32, pair, pairAdd, pairReadLE, pairRotl, pairRotr, pairWriteLE, pairXor, type Pair } from './errors'
import { branch as passportBranch, sm3, xmxor } from './passport-sign'
import { carrier } from './playback-v5-carrier'
import { HASH_TABLE, KEY as KEY_HEX, MAGIC as MAGIC_HEX } from './playback-v5-constants'

export type V5Values = Record<string, string>

export interface V5Process {
  nonce: string
  started: number
  now?: number
  launch?: number
  pid?: number
}

export interface V5SignedRequest {
  query: string
  headers: Record<string, string>
}

let magicCache: Buffer | null = null
let keyCache: Buffer | null = null
function magic(): Buffer {
  if (!magicCache) magicCache = Buffer.from(MAGIC_HEX, 'hex')
  return magicCache
}
function keyBytes(): Buffer {
  if (!keyCache) keyCache = Buffer.from(KEY_HEX, 'hex')
  return keyCache
}
const started = Date.now()
let processNonceCache: string | null = null
function processNonce(): string {
  if (processNonceCache === null) {
    processNonceCache = randomBytes(18)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  }
  return processNonceCache
}

function rol(x: number, n: number): number {
  n &= 31
  return ((x << n) | (x >>> ((32 - n) & 31))) >>> 0
}

function rol8(x: number, n: number): number {
  return ((x << n) | (x >>> (8 - n))) & 255
}

function f13(q: Buffer, m: Buffer, ts: number): Buffer {
  const seed = 0x9d4a97c2
  const count = (seed + ts) >>> 0
  const pad = Buffer.from([0xfa, 0x45, 0x61, 0xd7])
  for (let i = 0; i < 4; i++) pad[i] = (pad[i] * 257) >>> ((count + 2) & 7)
  const data = Buffer.concat([q, m, le32(ts), pad, Buffer.from('00000000000001a0', 'hex')])
  const words = new Array<number>(128)
  let i: number
  for (i = 0; i < 16; i++) words[i] = data.readUInt32BE(i * 4)
  for (i = 0; i < 112; i++) {
    const x = words[i + 1]
    const y = words[i + 14]
    words[i + 16] =
      (words[i] +
        words[i + 9] +
        ((rol(x, 14) ^ rol(x, 25) ^ (x >>> 3)) >>> 0) +
        ((rol(y, 13) ^ rol(y, 15) ^ (y >>> 10)) >>> 0)) >>>
      0
  }
  const initial = [0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866, 2874125293, 2152413264].map(
    (n) => rol(n, -(count & 31)),
  )
  const d = initial.slice()
  for (i = 0; i < 96; i++) {
    const base = (seed + i) >>> 0
    const n1 = (((d[4] ^ d[0]) & d[1]) ^ d[4]) >>> 0
    const n2 = (rol(d[1], 26) ^ rol(d[1], 21) ^ rol(d[1], 7)) >>> 0
    const n4 =
      (words[base & 127] +
        n1 +
        n2 +
        rol(HASH_TABLE[base & 63], -((count + 1) & 31)) +
        d[6]) >>>
      0
    const n5 = (rol(d[3], 30) ^ rol(d[3], 19) ^ rol(d[3], 10)) >>> 0
    const n6 = ((d[3] & d[5]) | ((d[3] | d[5]) & d[2])) >>> 0
    const old = d[7]
    d.unshift(d.pop() as number)
    d[7] = (n5 + n6 + n4) >>> 0
    d[0] = (old + n4) >>> 0
  }
  const ret = Buffer.alloc(32)
  const out = Buffer.alloc(20)
  for (i = 0; i < 8; i++) ret.writeUInt32BE((d[i] + initial[i]) >>> 0, i * 4)
  for (i = 0; i < 16; i++) out[i] = ret[i] ^ ret[i + 16]
  let check = 0x20220420
  for (i = 0; i < 12; i++) {
    check =
      (i & 1
        ? (check >>> 5) ^ check ^ ~(out[i] | (check << 11))
        : (check >>> 3) ^ check ^ out[i] ^ (check << 7)) >>> 0
  }
  out.writeUInt32LE((((check | 4) ^ 0x1000000) | 0x20) >>> 0, 16)
  return out
}

function varint(out: number[], n: number): void {
  let value = n
  while (value > 127) {
    out.push((value % 128) | 128)
    value = Math.floor(value / 128)
  }
  out.push(value)
}

function sint(out: number[], tag: number, n: number): void {
  varint(out, tag * 8)
  varint(out, n < 0 ? -n * 2 - 1 : n * 2)
}

function blob(out: number[], tag: number, value: Uint8Array): void {
  if (!value.length) return
  varint(out, tag * 8 + 2)
  varint(out, value.length)
  for (let i = 0; i < value.length; i++) out.push(value[i])
}

function text(out: number[], tag: number, value: string): void {
  blob(out, tag, Buffer.from(value))
}

function proto(values: V5Values, ts: number, nonce: number, q: Buffer, hash: Buffer, process: V5Process): Buffer {
  const device: number[] = []
  const env: number[] = []
  const counters: number[] = []
  const p: number[] = []
  sint(device, 1, 1)
  sint(device, 2, 2)
  text(device, 3, '8662')
  text(device, 4, values.device_id)
  text(device, 5, process.nonce)
  text(device, 6, '!noperm!')
  text(device, 12, 'Asia/Shanghai,8')
  text(device, 13, 'zh_CN')
  text(device, 22, values.os_version)
  sint(device, 25, process.started)
  text(device, 30, values.device_type)
  text(device, 31, 'HONOR')
  text(device, 32, values.device_type)
  text(device, 34, 'HONOR')
  text(env, 6, 'v04.10.03.04-bugfix')
  text(env, 8, values.channel)
  blob(env, 12, Buffer.from(device))
  text(env, 14, values.version_name)
  ;[1, 2, 3, 5].forEach((n) => {
    sint(counters, n, 1)
  })
  blob(p, 1, magic())
  sint(p, 2, 5)
  sint(p, 3, nonce)
  text(p, 4, '8662')
  text(p, 5, values.device_id)
  text(p, 6, '646637794')
  text(p, 7, values.version_name)
  text(p, 8, 'v04.10.03-ml-android')
  sint(p, 9, 0x040a0300)
  blob(p, 10, Buffer.alloc(8))
  sint(p, 12, ts)
  blob(p, 13, hash)
  blob(p, 14, q.subarray(0, 6))
  blob(p, 15, Buffer.from(counters))
  sint(p, 17, ts)
  text(p, 20, 'none')
  // v04.10.03 uses wire value 738; 754 receives HTTP 200 / an empty body.
  sint(p, 21, 369)
  blob(p, 23, Buffer.from(env))
  text(
    p,
    24,
    '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}',
  )
  return Buffer.from(p)
}

// Official device envelope adapted from OOIUa/hongguo-android v0.8.0
// (12e373137e33f0155cbc33484dfdfdfa632c9906, GPL-3.0-only).
// Keep the older envelope available for existing fallback paths and wire vectors.
function officialProto(
  values: V5Values,
  ts: number,
  nonce: number,
  q: Buffer,
  hash: Buffer,
  process: V5Process,
): Buffer {
  const device: number[] = []
  const env: number[] = []
  const counters: number[] = []
  const sub: number[] = []
  const p: number[] = []
  let token = String(process.nonce)
  if (token.length !== 25 || token.charAt(0) !== 'A') {
    token = 'A' + (token + 'AAAAAAAAAAAAAAAAAAAAAAAA').slice(0, 24)
  }
  const brand = values.device_brand || 'HONOR'
  const type = values.device_type
  sint(device, 1, 1)
  sint(device, 2, 2)
  text(device, 3, '8662')
  text(device, 4, values.device_id)
  text(device, 5, token)
  text(device, 6, '!noperm!')
  sint(device, 7, -888888)
  sint(device, 8, -888888)
  sint(device, 9, 3)
  sint(device, 10, -888888)
  text(device, 11, '!notset!')
  text(device, 12, 'Asia/Shanghai,8')
  text(device, 13, 'zh_CN')
  sint(device, 14, 4)
  for (let i = 16; i <= 21; i++) {
    // Six fixed32 floats, each +0.0. Avoid a new host primitive.
    varint(device, i * 8 + 5)
    device.push(0, 0, 0, 0)
  }
  text(device, 22, values.os_version)
  sint(device, 23, 41)
  sint(device, 24, 36)
  sint(device, 25, process.started)
  sint(device, 26, process.started)
  sint(device, 27, process.started)
  sint(device, 28, process.now ?? 0)
  sint(device, 29, -1)
  text(device, 30, type)
  text(device, 31, brand)
  text(device, 32, type)
  text(device, 33, type)
  text(device, 34, brand)
  text(device, 35, brand)
  text(device, 36, brand)
  sint(device, 38, 31)
  sint(env, 1, process.launch ?? 0)
  sint(env, 2, 247235599)
  sint(env, 3, 247235596)
  sint(env, 5, 7)
  text(env, 6, 'v04.10.03.04-bugfix')
  sint(env, 7, process.pid ?? 0)
  text(env, 8, values.channel)
  blob(env, 12, Buffer.from(device))
  sint(sub, 1, ts)
  sint(sub, 2, -2)
  sint(sub, 4, 200)
  blob(env, 13, Buffer.from(sub))
  text(env, 14, values.version_name)
  sint(counters, 1, 305)
  sint(counters, 2, 4)
  sint(counters, 3, 694367)
  sint(counters, 5, 1621072674)
  blob(p, 1, magic())
  sint(p, 2, 5)
  sint(p, 3, nonce)
  text(p, 4, '8662')
  text(p, 5, values.device_id)
  text(p, 6, '646637794')
  text(p, 7, values.version_name)
  text(p, 8, 'v04.10.03-ml-android')
  sint(p, 9, 0x040a0300)
  blob(p, 10, Buffer.from('4480000000000000', 'hex'))
  sint(p, 12, ts)
  blob(p, 13, hash)
  blob(p, 14, q.subarray(0, 6))
  blob(p, 15, Buffer.from(counters))
  text(p, 16, token)
  sint(p, 17, ts)
  text(p, 20, 'none')
  sint(p, 21, 312)
  blob(p, 23, Buffer.from(env))
  text(
    p,
    24,
    '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}',
  )
  return Buffer.from(p)
}

export function medusa(
  values: V5Values,
  ts: number,
  q: Buffer,
  m: Buffer,
  n: number[],
  process: V5Process,
  official?: boolean,
): string {
  const hash = f13(q, m, ts)
  const message = (official ? officialProto : proto)(values, ts, n[0], q, hash, process)
  const key = sm3(Buffer.concat([keyBytes(), le32(n[1]), keyBytes()]))
  const high = (n[1] >>> 16) & 255
  const seed = le32(~(((high << 11) | (n[1] >>> 24)) ^ (high >>> 5) ^ high))
  const flags = official ? Buffer.from('4480000000000000', 'hex') : Buffer.alloc(8)
  const transformed = Buffer.concat([flags, xmxor(message, key)]).reverse()
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[~i & 3]
  const check = (0x18000001 | ((q[0] & 63) << 14) | ((hash[0] & 63) << 8)) >>> 0
  const packed = Buffer.concat([
    Buffer.from([0xca]),
    le32(n[2]),
    le32(check),
    transformed,
    le32(n[1]).subarray(2),
  ])
  const encrypted = carrier(packed, ts, md5(keyBytes().subarray(0, 16)), md5(keyBytes().subarray(16)))
  const prefix = Buffer.concat([le32(5), magic()])
  const timestamp = le32(ts)
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= timestamp[i & 3]
  return Buffer.concat([prefix, le32(n[1]).subarray(0, 2), Buffer.from([0, 1]), encrypted]).toString('base64')
}

export function tune(values: V5Values, body: Uint8Array, stamp: number): { query: string; q: Buffer; m: Buffer } {
  return tuneKeys(values, body, stamp, [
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
    '_rticket',
  ])
}

export function tuneKeys(
  values: V5Values,
  body: Uint8Array,
  stamp: number,
  keys: string[],
  official?: boolean,
): { query: string; q: Buffer; m: Buffer } {
  for (let offset = 0; offset < 1024; offset++) {
    const query = keys
      .map((key) => {
        const value = key === '_rticket' ? String(stamp + offset) : values[key]
        return (
          key +
          '=' +
          // Android URLEncoder keeps '*' literal; its exact query is signed.
          encodeURIComponent(value).replace(official ? /[!'()]/g : /[!'()*]/g, (c) => {
            return '%' + c.charCodeAt(0).toString(16).toUpperCase()
          })
        )
      })
      .join('&')
    const b = official
      ? officialBranch(query, body, Math.floor(stamp / 1000))
      : passportBranch(query, body, Math.floor(stamp / 1000))
    if ((b.iv & 15) === 12) return { query, q: b.q, m: b.m }
  }
  throw new Error('unable to select v5 signature branch')
}

export function officialBranch(
  query: string,
  body: Uint8Array,
  ts: number,
): { iv: number; q: Buffer; m: Buffer } {
  const q = sm3(Buffer.from(query))
  const m = md5(body)
  let iv = 0x20230928
  // The official GET hashes an empty byte body, rather than using 16 zeros.
  ;[q, m, le32(ts)].forEach((bytes) => {
    for (let i = 0; i < bytes.length; i++) {
      iv = i & 1 ? ~((iv >>> 7) ^ iv ^ (bytes[i] | (iv << 12))) : (iv >>> 4) ^ iv ^ (iv << 6) ^ bytes[i]
      iv >>>= 0
    }
  })
  return { iv: iv >>> 0, q, m }
}

export function sign(values: V5Values, body: Uint8Array, stamp: number): V5SignedRequest {
  return signKeys(values, body, stamp, [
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
    '_rticket',
  ])
}

export function signKeys(
  values: V5Values,
  body: Uint8Array,
  stamp: number,
  keys: string[],
  random: RandomSource = randomBytes,
): V5SignedRequest {
  const tuned = tuneKeys(values, body, stamp, keys)
  const ts = Math.floor(stamp / 1000) >>> 0
  const n = [drawRandom32(random), drawRandom32(random), drawRandom32(random), drawRandom32(random)]
  return {
    query: tuned.query,
    headers: {
      'X-Khronos': String(ts),
      'X-Helios': helios(ts, n[3]),
      'X-Medusa': medusa(values, ts, tuned.q, tuned.m, n, {
        nonce: processNonce(),
        started,
      }),
      'X-SS-STUB': tuned.m.toString('hex').toUpperCase(),
    },
  }
}

export function signOfficial(
  values: V5Values,
  body: Uint8Array,
  stamp: number,
  random: RandomSource = randomBytes,
): V5SignedRequest {
  const keys = Object.keys(values).concat(['_rticket'])
  const tuned = tuneKeys(values, body, stamp, keys, true)
  const ts = Math.floor(stamp / 1000) >>> 0
  const next32 = (): number => drawRandom32(random)
  const n = [next32(), next32(), next32(), next32()]
  const process: V5Process = {
    nonce: processNonce(),
    started,
    now: Date.now(),
    launch: Math.floor((next32() / 4294967296) * 21) + 100,
    pid: Math.floor((next32() / 4294967296) * 2000) + 10001,
  }
  const headers: Record<string, string> = {
    'X-Khronos': String(ts),
    'X-Helios': helios(ts, n[3]),
    'X-Medusa': medusa(values, ts, tuned.q, tuned.m, n, process, true),
  }
  if (body.length) headers['X-SS-STUB'] = tuned.m.toString('hex').toUpperCase()
  return { query: tuned.query, headers }
}

export function helios(ts: number, nonce: number): string {
  const key = md5(Buffer.concat([le32(nonce), Buffer.from('8662')]))
  const raw = Buffer.from(key.toString('hex'))
  let k = pairReadLE(raw, 0)
  let pending: Pair[] = [pairReadLE(raw, 8), pairReadLE(raw, 16), pairReadLE(raw, 24)]
  const rounds: Pair[] = [k]
  for (let i = 0; i < 33; i++) {
    const x = pairXor(pairAdd(pairRotr(pending[0], 8), k), pair(i, 0))
    pending = [pending[1], pending[2], x]
    k = pairXor(x, pairRotl(k, 3))
    rounds.push(k)
  }
  const text = Buffer.from(String(ts) + '-646637794-8662')
  const pad = 16 - (text.length % 16)
  const plain = Buffer.concat([text, Buffer.alloc(pad, pad)])
  const out = Buffer.concat([le32(nonce), Buffer.alloc(plain.length)])
  for (let at = 0; at < plain.length; at += 16) {
    let a = pairReadLE(plain, at)
    let b = pairReadLE(plain, at + 8)
    for (let i = 0; i < rounds.length; i++) {
      b = pairXor(rounds[i], pairAdd(a, pairRotr(b, 8)))
      a = pairXor(b, pairRotl(a, 3))
    }
    pairWriteLE(out, 4 + at, a)
    pairWriteLE(out, 12 + at, b)
  }
  return out.toString('base64')
}

export { f13, officialProto, proto, rol8 }
