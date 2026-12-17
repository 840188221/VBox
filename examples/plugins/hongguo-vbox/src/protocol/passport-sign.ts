// Ported from the upstream hongguo playback resolver (`passport-sign` factory).
// Upstream sources: webos/service (GPL-3.0-only portions; see THIRD_PARTY_NOTICES.md).
import {
  Buffer,
  aesCbcEncryptNoPad,
  md5,
  random32,
  randomBytes,
  sm3,
  type RandomSource,
} from './crypto'
import {
  appendVarint,
  le32,
  pair,
  pairAdd,
  pairReadLE,
  pairRotl,
  pairRotr,
  pairWriteLE,
  pairXor,
  reverse8,
  rol32,
  rol8,
  type Pair,
} from './errors'
import { MD5C, ORDERS_HEX, SBOX_HEX } from './passport-sign-constants'

let sboxCache: Buffer | null = null
let ordersCache: Buffer | null = null
function sboxTable(): Buffer {
  if (!sboxCache) sboxCache = Buffer.from(SBOX_HEX, 'hex')
  return sboxCache
}
function ordersTable(): Buffer {
  if (!ordersCache) ordersCache = Buffer.from(ORDERS_HEX, 'hex')
  return ordersCache
}
export { sm3 }

export type SignValues = Record<string, string | number | undefined> & { _rticket?: string }

export interface SignedRequest {
  query: string
  headers: Record<string, string>
}

export interface BranchResult {
  iv: number
  q: Buffer
  m: Buffer
}

function passportIV(data: Uint8Array, initial: number): number {
  let iv = initial >>> 0
  for (let i = 0; i < data.length; i++) {
    const x = data[i]
    if ((i & 1) === 0) iv = (iv >>> 4) ^ iv ^ (iv << 6) ^ x
    else iv = ~((iv >>> 7) ^ iv ^ (x | (iv << 12)))
    iv >>>= 0
  }
  return iv >>> 0
}

export function branch(query: string, body: Uint8Array, ts: number): BranchResult {
  const q = sm3(Buffer.from(query))
  const m = body.length ? md5(body) : Buffer.alloc(16)
  const iv = passportIV(le32(ts), passportIV(m, passportIV(q, 0x20230928)))
  return { iv, q, m }
}

export function queryEscape(value: unknown): string {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+')
}

export function sortedQuery(values: Record<string, unknown>): string {
  return Object.keys(values)
    .sort()
    .map((k) => queryEscape(k) + '=' + queryEscape(values[k]))
    .join('&')
}

function protoSint(out: number[], field: number, n: number): void {
  appendVarint(out, field << 3)
  appendVarint(out, n < 0 ? -n * 2 - 1 : n * 2)
}

function protoBlob(out: number[], field: number, data: Uint8Array): void {
  if (!data.length) return
  appendVarint(out, (field << 3) | 2)
  appendVarint(out, data.length)
  for (let i = 0; i < data.length; i++) out.push(data[i])
}

function protoText(out: number[], field: number, text: string): void {
  protoBlob(out, field, Buffer.from(text))
}

function protoFloat(out: number[], field: number, n: number): void {
  appendVarint(out, (field << 3) | 5)
  const b = Buffer.alloc(4)
  b.writeFloatLE(n, 0)
  for (let i = 0; i < b.length; i++) out.push(b[i])
}

function protoDevice(deviceID: string): Buffer {
  const d: number[] = []
  protoSint(d, 1, 1)
  protoSint(d, 2, 2)
  protoText(d, 3, '8662')
  protoText(d, 4, deviceID)
  protoText(d, 5, 'Ai6svO3PyrwDOUSmO6ZcResxu')
  protoText(d, 6, '!noperm!')
  protoSint(d, 7, -888888)
  protoSint(d, 8, -888888)
  protoSint(d, 9, 3)
  protoSint(d, 10, -888888)
  protoText(d, 11, '!notset!')
  protoText(d, 12, 'Asia/Shanghai,8')
  protoText(d, 13, 'zh_CN')
  protoSint(d, 14, 4)
  ;[255.24993896484375, 35.58599090576172, 3.467449188232422, 3.467449188232422, 255.1754913330078, 42.17544174194336].forEach(
    (x, i) => protoFloat(d, 16 + i, x),
  )
  protoText(d, 22, '16')
  protoSint(d, 23, 41)
  protoSint(d, 24, 36)
  for (let f = 25; f <= 28; f++) protoSint(d, f, 1728388016635 + (f === 28 ? 2 : 0))
  protoSint(d, 29, -1)
  ;['25053RT47C', 'Redmi', '25053RT47C', '25053RT47C', 'Redmi', 'Redmi', 'Redmi'].forEach((x, i) =>
    protoText(d, 30 + i, x),
  )
  protoSint(d, 38, 31)
  return Buffer.from(d)
}

function passportProto(
  query: string,
  ts: number,
  nonce: number,
  deviceID: string,
  q: Buffer,
  m: Buffer,
  f13: Buffer,
  version?: string,
): Buffer {
  const ver = version || '7.3.5.32'
  const device = protoDevice(deviceID)
  const report: number[] = []
  const env: number[] = []
  const count: number[] = []
  const p: number[] = []
  protoSint(report, 1, ts)
  protoSint(report, 2, -2)
  protoSint(report, 4, 200)
  protoSint(env, 1, 110)
  protoSint(env, 2, 146331399)
  protoSint(env, 3, 146331396)
  protoSint(env, 5, 7)
  protoText(env, 6, 'v04.06.04.03-bugfix')
  protoSint(env, 7, 11001)
  protoBlob(env, 12, device)
  protoBlob(env, 13, Buffer.from(report))
  protoText(env, 14, ver)
  protoSint(count, 1, 111)
  protoSint(count, 2, 10)
  protoSint(count, 3, 694367)
  protoSint(count, 5, 586952199)
  protoBlob(p, 1, Buffer.from('f7e85ffad7d7dc3bd62ac87057cf6118', 'hex'))
  protoSint(p, 2, 3)
  protoSint(p, 3, nonce)
  protoText(p, 4, '8662')
  protoText(p, 5, deviceID)
  protoText(p, 6, '1588093228')
  protoText(p, 7, ver)
  protoText(p, 8, 'v04.06.04-ml-android')
  protoSint(p, 9, 67503104)
  protoBlob(p, 10, Buffer.from('4001000000000000', 'hex'))
  protoSint(p, 12, ts)
  protoBlob(p, 13, f13)
  protoBlob(p, 14, q.subarray(0, 6))
  protoBlob(p, 15, Buffer.from(count))
  protoText(p, 16, 'AXYQOS6n2m60x1fVZHIrH3iol')
  protoSint(p, 17, ts)
  protoBlob(p, 19, sm3(Buffer.concat([Buffer.from(query), m, Buffer.from('none')])))
  protoText(p, 20, 'none')
  protoSint(p, 21, 312)
  protoBlob(p, 23, Buffer.from(env))
  protoText(
    p,
    24,
    '{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}',
  )
  return Buffer.from(p)
}

export function passportF13(iv: number, ts: number, q: Buffer, m: Buffer): Buffer {
  const group = Math.floor(((iv & 15) - 2) / 3)
  const seeds = [0x8980f29b, 0xeb549c7f, 0xb08726db, 0xd40cb5e6, 0xe8f559e4]
  const count = (seeds[group] + ts) >>> 0
  const shift = (count + 5) & 7
  const pad = Buffer.from('8496779dd4150bf8', 'hex')
  for (let pi = 0; pi < pad.length; pi++) pad[pi] = ((pad[pi] * 257) >>> shift) & 255
  const msg = Buffer.concat([q, m, le32(ts), pad, Buffer.from([0xa0, 1, 0, 0])])
  const start = [0x79e0f2fb, 0xc8b52570, 0xebc2f8cd, 0x7c104d93]
  const end = [0x19be4866, 0xe85986b4, 0xe19b326e, 0x71d1d7d4]
  const shifts = [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
  ]
  const s = start.map((x) => rol32(x, -(count & 31)))
  const e = end.map((x) => rol32(x, -((count + 6) & 31)))
  let a = s[0]
  let b = s[1]
  let c = s[2]
  let d = s[3]
  for (let i = 0; i < 64; i++) {
    const round = Math.floor(i / 16)
    const f =
      round === 0
        ? (b & c) | (~b & d)
        : round === 1
          ? (b & d) | (c & ~d)
          : round === 2
            ? b ^ c ^ d
            : c ^ (b | ~d)
    const idx = ordersTable()[group * 64 + i]
    const word = msg.readUInt32LE(idx * 4)
    const x = (b + rol32((a + f + word + rol32(MD5C[i], -((count + 1) & 31))) >>> 0, shifts[round][i % 4])) >>> 0
    a = d
    d = c
    c = b
    b = x
  }
  const result = Buffer.alloc(20)
  ;[a, b, c, d].forEach((x, i) => {
    result.writeUInt32LE(((s[i] + x) ^ e[i]) >>> 0, i * 4)
  })
  let check = 0x20220420
  for (let i = 0; i < 12; i++) {
    const v = result[i]
    check =
      i & 1
        ? ((check >>> 5) ^ check ^ ~(v | (check << 11))) >>> 0
        : ((check >>> 3) ^ check ^ v ^ (check << 7)) >>> 0
  }
  result.writeUInt32LE(((check | 4) ^ 0x1000000) >>> 0, 16)
  return result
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
  const text = Buffer.from(String(ts) + '-1588093228-8662')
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

export function gorgon(query: string, body: Uint8Array, ts: number, nonce: number): string {
  const q = md5(Buffer.from(query))
  const m = body.length ? md5(body) : Buffer.alloc(16)
  const data = Buffer.alloc(20)
  q.copy(data, 0, 0, 4)
  m.copy(data, 4, 0, 4)
  data.writeUInt32LE(67503104, 12)
  data.writeUInt32BE(ts >>> 0, 16)
  const key = [0x4a, 0x40, 0x16, (nonce >>> 8) & 255, 0x47, 0x6c, 1, nonce & 255]
  const s = new Array<number>(256)
  for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  let i = 0
  for (i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % 8]) & 255
    s[i] = s[j]
  }
  j = 0
  for (i = 0; i < 20; i++) {
    j += s[i + 1]
    const y = s[j & 255]
    s[i + 1] = y
    data[i] ^= s[(y * 2) & 255]
  }
  for (i = 0; i < 20; i++) {
    data[i] = rol8(data[i], 4)
    const next = i < 19 ? data[i + 1] : data[0]
    data[i] = ~(reverse8(data[i] ^ next) ^ 20) & 255
  }
  const head = Buffer.from([0x84, 4, nonce & 255, (nonce >>> 8) & 255, 0x40, 1])
  return Buffer.concat([head, data]).toString('hex')
}

export function xmxor(data: Uint8Array, key: Uint8Array): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i++) {
    const k = (i * 4) & 28
    const a = key[k]
    const b = key[k + 1]
    let v = (~(rol8(data[i], 4) + a) ^ b) & 255
    v = (rol8(v, 3) + b) & 255
    out[out.length - 1 - i] = ~(v ^ a) & 255
  }
  const flag = out[out.length - 1] ^ out[out.length - 2]
  const old = out[0]
  out[0] = (out[0] + ~flag) & 255
  out[1] = (out[1] + (out[0] ^ out[out.length - 1] ^ 254)) & 255
  out[2] = (out[2] + ((flag - old) ^ rol8(out[1], 3) ^ 2)) & 255
  for (let i = 0; i < out.length - 4; i++) {
    out[i + 3] = (out[i + 3] + ~(rol8(out[i + 2], 3) ^ out[i + 1] ^ (i + 3))) & 255
  }
  out[out.length - 1] ^= out[out.length - 2]
  let sum = 0
  for (let i = 1; i < out.length; i++) sum = (sum + out[i]) & 255
  out[0] = ((out[0] ^ out[1]) + sum) & 255
  return out
}

export function aesV3(data: Buffer, ts: number): Buffer {
  if (data.length < 248) throw new Error('signature payload is too short')
  const branchId = ts & 3
  const box = sboxTable().subarray(branchId * 256, (branchId + 1) * 256)
  const con = [
    [1, 0, 2, 3],
    [2, 0, 3, 1],
    [0, 1, 3, 2],
    [1, 0, 2, 3],
  ][branchId]
  const orders = [
    [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
    [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
    [0, 9, 14, 7, 4, 13, 2, 11, 8, 1, 6, 3, 12, 5, 10, 15],
    [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
  ][branchId]
  const init = [0xca025ddc, 0x823dc546, 0xc9420583, 0xc298225f][branchId]
  const key = Buffer.from('f1593376766ea98d34f31b057a9d5be4', 'hex')
  const mk = Buffer.alloc(48)
  let r = 8
  for (let j = 0; j < 16; j++) mk[j] = key[j] ^ ((init >>> ((j % 4) * 8)) & 255)
  for (let j = 4; j < 12; j++) {
    let prev = Buffer.from(mk.subarray(j * 4 - 4, j * 4))
    if (j % 4 === 0) {
      prev = Buffer.from([
        ((init >>> (r & 24)) & 255) ^ box[prev[1]],
        box[prev[2]],
        box[prev[3]],
        box[prev[0]],
      ])
    }
    r += 2
    for (let k = 0; k < 4; k++) mk[j * 4 + k] = prev[k] ^ mk[j * 4 + k - 16]
  }
  const block = (src: Uint8Array): Buffer => {
    const b = Buffer.from(src)
    const add = (base: number): void => {
      for (let z = 0; z < b.length; z++) b[z] ^= mk[base + Math.floor(z / 4) * 4 + con[z % 4]]
    }
    add(0)
    for (let round = 1; round <= 2; round++) {
      let prev = Buffer.from(b)
      for (let z = 0; z < b.length; z++) {
        const index = orders[z]
        b[z] = box[prev[con[Math.floor(index / 4)] * 4 + (index % 4)]]
      }
      if (round === 1) {
        prev = Buffer.from(b)
        for (let z = 0; z < b.length; z++) b[z] = prev[Math.floor(z / 4) * 4 + con[z % 4]]
        const xt = (x: number): number => (x & 128 ? ((x << 1) ^ 0x1b) & 255 : (x << 1) & 255)
        for (let col = 0; col < 4; col++) {
          const aa = b[col]
          const cc = b[4 + col]
          const dd = b[8 + col]
          const ee = b[12 + col]
          const t = aa ^ cc ^ dd ^ ee
          b[col] ^= t ^ xt(aa ^ cc)
          b[4 + col] ^= t ^ xt(cc ^ dd)
          b[8 + col] ^= t ^ xt(dd ^ ee)
          b[12 + col] ^= t ^ xt(ee ^ aa)
        }
      }
      add(round * 16)
    }
    for (let z = 0; z < b.length; z++) b[z] ^= mk[16 + z]
    return b
  }
  const plain = Buffer.alloc(32)
  for (let j = 0; j < 31; j++) {
    const off = j * 8
    const v = data[off]
    plain[j] =
      ((v >>> 4) & 2) |
      (data[off + 1] & 64) |
      ((data[off + 2] >>> 2) & 1) |
      ((data[off + 3] << 3) & 128) |
      ((data[off + 4] >>> 1) & 4) |
      ((data[off + 5] << 3) & 16) |
      ((data[off + 6] << 5) & 32) |
      ((data[off + 7] >>> 4) & 8)
  }
  plain[31] = 1
  let previous = Buffer.from('1fe109a4125283f418de9e051a969e12', 'hex')
  const encrypted = Buffer.alloc(32)
  for (let j = 0; j < 32; j += 16) {
    for (let k = 0; k < 16; k++) plain[j + k] ^= previous[k]
    previous = block(plain.subarray(j, j + 16))
    previous.copy(encrypted, j)
  }
  const out = Buffer.concat([Buffer.from([encrypted[31]]), data])
  for (let j = 0; j < 31; j++) {
    const v = encrypted[j]
    const base = 1 + j * 8
    out[base + 0] = (out[base + 0] & ~32) | ((v << 4) & 32)
    out[base + 1] = (out[base + 1] & ~64) | (v & 64)
    out[base + 2] = (out[base + 2] & ~4) | ((v << 2) & 4)
    out[base + 3] = (out[base + 3] & ~16) | ((v >>> 3) & 16)
    out[base + 4] = (out[base + 4] & ~8) | ((v << 1) & 8)
    out[base + 5] = (out[base + 5] & ~2) | ((v >>> 3) & 2)
    out[base + 6] = (out[base + 6] & ~1) | ((v >>> 5) & 1)
    out[base + 7] = (out[base + 7] & 127) | ((v << 4) & 128)
  }
  return out
}

export function medusa(
  query: string,
  ts: number,
  nonce: number,
  hashRand: number,
  xmRand: number,
  deviceID: string,
  iv: number,
  q: Buffer,
  m: Buffer,
  version?: string,
): Buffer {
  const f13 = passportF13(iv, ts, q, m)
  let p: Buffer = passportProto(query, ts, nonce, deviceID, q, m, f13, version)
  const signKey = Buffer.from('8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5', 'hex')
  const key = sm3(Buffer.concat([signKey, le32(hashRand), signKey]))
  const d1 = (hashRand >>> 16) & 255
  const seed = le32(~(((d1 << 11) | (hashRand >>> 24)) ^ (d1 >>> 5) ^ d1) >>> 0)
  p = Buffer.concat([Buffer.from('4001000000000000', 'hex'), xmxor(p, key)])
  p = Buffer.from(p).reverse()
  for (let i = 0; i < p.length; i++) p[i] ^= seed[(~i) & 3]
  const check = (0x18000001 | ((q[0] & 63) << 14) | ((f13[0] & 63) << 8)) >>> 0
  const body = Buffer.concat([
    Buffer.from([0x35]),
    le32(xmRand),
    le32(check),
    p,
    le32(hashRand).subarray(2),
  ])
  const encrypted = aesV3(body, ts)
  const header = Buffer.from('03000000f7e85ffad7d7dc3bd62ac87057cf6118', 'hex')
  for (let i = 0; i < 20; i += 4) {
    header.writeUInt32LE((header.readUInt32LE(i) ^ ts) >>> 0, i)
  }
  return Buffer.concat([header, le32(hashRand).subarray(0, 2), Buffer.from([0, 1]), encrypted])
}

export function tune(
  values: SignValues,
  body: Uint8Array,
  stamp: number,
): { query: string; branch: BranchResult; stamp: number } {
  for (let i = 0; i < 256; i++) {
    values._rticket = String(stamp + i)
    const query = sortedQuery(values)
    const b = branch(query, body, Math.floor(stamp / 1000))
    if ((b.iv & 15) % 3 === 2) return { query, branch: b, stamp: stamp + i }
  }
  throw new Error('unable to select signature branch')
}

export function sign(
  values: SignValues,
  bodyBytes: Uint8Array,
  stamp: number,
  deviceID: string,
  version?: string,
  random: RandomSource = randomBytes,
): SignedRequest {
  const tuned = tune(values, bodyBytes, stamp)
  const query = tuned.query
  const b = tuned.branch
  const ts = Math.floor(stamp / 1000) >>> 0
  const next32 = (): number => random32(random)
  const n = [next32(), next32(), next32(), next32()]
  const med = medusa(query, ts, n[0], n[1], n[2], deviceID, b.iv, b.q, b.m, version)
  const headers: Record<string, string> = {
    'X-Khronos': String(ts),
    'X-SS-Req-Ticket': String(values._rticket),
    'X-Helios': helios(ts, n[3]),
    'X-Medusa': med.toString('base64'),
    'X-Gorgon': gorgon(query, bodyBytes, ts, n[0] & 65535),
  }
  if (bodyBytes.length) headers['X-SS-STUB'] = b.m.toString('hex').toUpperCase()
  return { query, headers }
}

// Playback 551 protocol shares SM3 and 32-bit pair arithmetic.
function playbackPad(data: Uint8Array): Buffer {
  const pad = 16 - (data.length % 16)
  return Buffer.concat([data, Buffer.alloc(pad, pad)])
}

function playbackParam(query: string, name: string): string {
  const parts = query.split('&')
  for (let i = 0; i < parts.length; i++) {
    const at = parts[i].indexOf('=')
    const key = at < 0 ? parts[i] : parts[i].slice(0, at)
    try {
      if (decodeURIComponent(key.replace(/\+/g, ' ')) === name) {
        return decodeURIComponent((at < 0 ? '' : parts[i].slice(at + 1)).replace(/\+/g, ' '))
      }
    } catch {
      // ignore malformed escapes
    }
  }
  return ''
}

function playbackVarint(out: number[], field: number, value: number): void {
  appendVarint(out, field * 8)
  appendVarint(out, value >>> 0)
}

function playbackBlob(out: number[], field: number, value: Uint8Array): void {
  appendVarint(out, field * 8 + 2)
  appendVarint(out, value.length)
  for (let i = 0; i < value.length; i++) out.push(value[i])
}

function playbackText(out: number[], field: number, value: string): void {
  playbackBlob(out, field, Buffer.from(value))
}

function playbackSimonKeys(seed?: Buffer | null): Pair[] {
  const raw = seed || Buffer.from('fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304', 'hex')
  const sequence = pair(0x046d678b, 0x3dc94c3a)
  const keys: Pair[] = []
  for (let i = 0; i < 4; i++) keys.push(pairReadLE(raw, i * 8))
  for (let i = 4; i < 72; i++) {
    const x = pairXor(pairRotr(keys[i - 1], 3), keys[i - 3])
    const bit = pairRotr(sequence, (i - 4) % 62).lo & 1
    keys.push(
      pairXor(
        pairXor(pairXor(pair(~keys[i - 4].lo, ~keys[i - 4].hi), x), pairRotr(x, 1)),
        pair(bit ^ 3, 0),
      ),
    )
  }
  return keys
}

export function playbackArgus(
  query: string,
  body: Uint8Array,
  ts: number,
  nonce: number,
  registered?: boolean,
): string {
  const p: number[] = []
  const counters: number[] = []
  const device: number[] = []
  playbackVarint(p, 1, 1077940818)
  playbackVarint(p, 2, 2)
  playbackVarint(p, 3, registered ? nonce & 0x7fffffff : nonce)
  playbackText(p, 4, playbackParam(query, 'aid') || '1967')
  playbackText(p, 5, playbackParam(query, 'device_id'))
  playbackText(p, 6, '1611921764')
  playbackText(p, 7, playbackParam(query, 'version_name'))
  playbackText(p, 8, registered ? 'v04.07.01-ml-android' : 'v04.04.05-ov-android')
  playbackVarint(p, 9, registered ? 135135744 : 134744640)
  playbackBlob(p, 10, Buffer.alloc(8))
  playbackVarint(p, 11, 0)
  playbackVarint(p, 12, ts << 1)
  playbackBlob(p, 13, sm3(body.length ? md5(body) : Buffer.alloc(16)).subarray(0, 6))
  playbackBlob(p, 14, sm3(query ? Buffer.from(query) : Buffer.alloc(16)).subarray(0, 6))
  playbackVarint(counters, 1, 1)
  playbackVarint(counters, 2, 1)
  playbackVarint(counters, 3, 1)
  playbackVarint(counters, 7, 0xc792eccc)
  playbackBlob(p, 15, Buffer.from(counters))
  playbackText(p, 16, registered ? '' : playbackParam(query, 'iid'))
  playbackText(p, 20, 'none')
  playbackVarint(p, 21, 738)
  if (registered) {
    playbackText(device, 1, '25053RT47C')
    playbackText(device, 2, '16')
    playbackText(device, 3, 'update_64')
    playbackVarint(device, 4, 2147483648)
  } else {
    playbackText(device, 1, 'NX551J')
    playbackVarint(device, 2, 8196)
    playbackVarint(device, 4, 0x80e0d800)
  }
  playbackBlob(p, 23, Buffer.from(device))
  playbackVarint(p, 25, 2)
  const registeredKey = Buffer.from(
    'ac1adaae95a7af94a5114ab3b3a97dd80050aa0a39314c40528caec95256c28c',
    'hex',
  )
  const plain = playbackPad(Buffer.from(p))
  const keys = playbackSimonKeys(
    registered ? sm3(Buffer.concat([registeredKey, Buffer.from('3ccc567b', 'hex'), registeredKey])) : null,
  )
  for (let at = 0; at < plain.length; at += 16) {
    let a = pairReadLE(plain, at)
    let b = pairReadLE(plain, at + 8)
    for (let i = 0; i < keys.length; i++) {
      const r1 = pairRotl(b, 1)
      const r8 = pairRotl(b, 8)
      const next = pairXor(
        pairXor(pairXor(a, pair(r1.lo & r8.lo, r1.hi & r8.hi)), pairRotl(b, 2)),
        keys[i],
      )
      a = b
      b = next
    }
    pairWriteLE(plain, at, a)
    pairWriteLE(plain, at + 8, b)
  }
  if (registered) {
    const registeredMask = Buffer.from('d04ffdffd04ffdff', 'hex')
    for (let i = 0; i < plain.length; i++) plain[i] ^= registeredMask[i % 8]
    let registeredFrame = Buffer.concat([registeredMask, plain])
    registeredFrame.reverse()
    registeredFrame = playbackPad(
      Buffer.concat([
        Buffer.from('a6e783ee7001100918', 'hex'),
        registeredFrame,
        Buffer.from('567b', 'hex'),
      ]),
    )
    const cipher = aesCbcEncryptNoPad(md5(registeredKey.subarray(0, 16)), md5(registeredKey.subarray(16)), registeredFrame)
    return Buffer.concat([Buffer.from('3ccc', 'hex'), cipher]).toString('base64')
  }
  const mask = Buffer.from('f2f7fcfff2f7fcff', 'hex')
  let frame = Buffer.concat([mask, plain, Buffer.from('eafb2cfe8568519154', 'hex')])
  for (let i = 8; i < frame.length; i++) frame[i] ^= mask[i % 8]
  frame.reverse()
  frame = playbackPad(Buffer.concat([frame, Buffer.from([0x61, 0x6f])]))
  const cipher = aesCbcEncryptNoPad(
    Buffer.from('d31e3718288a1027baab59f146a09a9c', 'hex'),
    Buffer.from('ea180a0336ed352fcd24e4d50018ae54', 'hex'),
    frame,
  )
  return Buffer.concat([Buffer.from([0xf2, 0x81]), cipher]).toString('base64')
}

export function playbackLadon(ts: number, aid: string, nonce: number): string {
  const seed = le32(nonce)
  const raw = Buffer.from(md5(Buffer.concat([seed, Buffer.from(aid)])).toString('hex'))
  let k = pairReadLE(raw, 0)
  let pending: Pair[] = [pairReadLE(raw, 8), pairReadLE(raw, 16), pairReadLE(raw, 24)]
  const keys: Pair[] = []
  for (let i = 0; i < 34; i++) {
    keys.push(k)
    const x = pairXor(pairAdd(pairRotr(pending[0], 8), k), pair(i, 0))
    pending = [pending[1], pending[2], x]
    k = pairXor(x, pairRotl(k, 3))
  }
  const plain = playbackPad(Buffer.from(String(ts) + '-1611921764-' + aid))
  for (let at = 0; at < plain.length; at += 16) {
    let a = pairReadLE(plain, at)
    let b = pairReadLE(plain, at + 8)
    for (let i = 0; i < keys.length; i++) {
      b = pairXor(keys[i], pairAdd(a, pairRotr(b, 8)))
      a = pairXor(b, pairRotl(a, 3))
    }
    pairWriteLE(plain, at, a)
    pairWriteLE(plain, at + 8, b)
  }
  return Buffer.concat([seed, plain]).toString('base64')
}

export function signPlayback(
  inputValues: SignValues,
  bodyBytes: Uint8Array,
  stamp: number,
  deviceID: string,
  random: RandomSource = randomBytes,
): SignedRequest {
  const values: SignValues = { ...inputValues, ts: String(Math.floor(stamp / 1000)) }
  const result = sign(values, bodyBytes, stamp, deviceID, values.version_name == null ? undefined : String(values.version_name), random)
  // Account Medusa and playback 551 are different profiles: sending both
  // causes HTTP 200 with an empty body.
  delete result.headers['X-Medusa']
  const ts = Math.floor(stamp / 1000) >>> 0
  Object.assign(result.headers, {
    'X-Argus': playbackArgus(result.query, bodyBytes, ts, random32(random)),
    'X-Ladon': playbackLadon(ts, values.aid == null ? '1967' : String(values.aid), random32(random)),
    'Sdk-Version': '2',
    'X-Xs-From-Web': '0',
    'X-Tt-Dt': '',
    'X-Tt-Store-Region': 'cn',
    'X-Tt-Store-Region-Src': 'did',
  })
  return result
}

export function signSingleRegistered(
  inputValues: SignValues,
  body: Uint8Array,
  stamp: number,
  random: RandomSource = randomBytes,
): SignedRequest {
  const params: SignValues = { ...inputValues, _rticket: String(stamp) }
  const query = sortedQuery(params)
  const ts = Math.floor(stamp / 1000) >>> 0
  const payload = Buffer.alloc(20)
  md5(Buffer.from(query)).copy(payload, 0, 0, 4)
  if (body.length) md5(body).copy(payload, 4, 0, 4)
  Buffer.from([0, 6, 11, 28]).copy(payload, 12)
  payload.writeUInt32BE(ts, 16)
  const key = Buffer.from('44b9b9d9a4aef9fca493aa757ca3c2c4a496938f', 'hex')
  for (let i = 0; i < 20; i++) payload[i] ^= key[i]
  for (let i = 0; i < 20; i++) {
    payload[i] = reverse8(rol8(payload[i], 4) ^ payload[(i + 1) % 20]) ^ 255 ^ 20
  }
  return {
    query,
    headers: {
      'X-Argus': playbackArgus(query, body, ts, random32(random), true),
      'X-Ladon': playbackLadon(ts, '8662', random32(random)),
      'X-Gorgon': Buffer.concat([Buffer.from('8404401c0000', 'hex'), payload]).toString('hex'),
      'X-Khronos': String(ts),
      'X-SS-Req-Ticket': String(stamp),
      'X-SS-STUB': md5(body).toString('hex').toUpperCase(),
    },
  }
}

function internationalGorgon(query: string, body: Uint8Array, ts: number, nonce: number): string {
  const q = md5(Buffer.from(query))
  const m = body.length ? md5(body) : Buffer.alloc(16)
  const data = Buffer.alloc(20)
  q.copy(data, 0, 0, 4)
  m.copy(data, 4, 0, 4)
  data.writeUInt32LE(67503104, 12)
  data.writeUInt32BE(ts >>> 0, 16)
  const key = [0x4a, 0x40, 0x16, (nonce >>> 8) & 255, 0x47, 0x6c, 1, nonce & 255]
  const s = new Array<number>(256)
  for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % 8]) & 255
    const swap = s[i]
    s[i] = s[j]
    s[j] = swap
  }
  let ii = 0
  j = 0
  for (let i = 0; i < data.length; i++) {
    ii = (ii + 1) & 255
    j = (j + s[ii]) & 255
    const swap = s[ii]
    s[ii] = s[j]
    s[j] = swap
    data[i] ^= s[(s[ii] + s[j]) & 255]
  }
  for (let i = 0; i < data.length; i++) {
    data[i] = rol8(data[i], 4)
    const next = i < 19 ? data[i + 1] : data[0]
    data[i] = ~(reverse8(data[i] ^ next) ^ 20) & 255
  }
  return Buffer.concat([Buffer.from([0x84, 4, nonce & 255, (nonce >>> 8) & 255, 0x40, 1]), data]).toString('hex')
}

export function signInternational(
  values: SignValues,
  bodyBytes: Uint8Array,
  stamp: number,
  random: RandomSource = randomBytes,
): SignedRequest {
  const tuned = tune(values, bodyBytes, stamp)
  const query = tuned.query
  const ts = Math.floor(tuned.stamp / 1000) >>> 0
  const raw = random(14)
  const be = Buffer.alloc(4)
  be.writeUInt32BE(ts, 0)
  const trace =
    ('00000000' + (tuned.stamp >>> 0).toString(16)).slice(-8) +
    '10' +
    Buffer.from(raw.subarray(6)).toString('hex')
  const headers: Record<string, string> = {
    'X-Khronos': String(ts),
    'X-SS-Req-Ticket': String(values._rticket),
    'X-Argus': le32(ts).toString('base64'),
    'X-Ladon': be.toString('base64'),
    'X-Helios': helios(ts, raw.readUInt32LE(2)),
    'X-Gorgon': internationalGorgon(query, bodyBytes, ts, raw.readUInt16LE(0)),
    'X-TT-Trace-Id': '00-' + trace + '-' + trace.slice(0, 16) + '-01',
  }
  if (bodyBytes.length) headers['X-SS-STUB'] = md5(bodyBytes).toString('hex').toUpperCase()
  return { query, headers }
}
