// SPDX-License-Identifier: GPL-3.0-only
// Playback-only 551 Argus/Ladon signing, ported to the plugin's SDK crypto facade.
// Adapted from N3urda/hongguoTV Argus.kt / jackotom/hongguo-drama playback-signature.js
// (upstream attributes GPL-3.0-only ch6vip/fqapp Rust sign modules). Protocol
// constants below are public algorithm parameters, not account credentials.
import { Buffer, aesCbcEncryptNoPad, md5, randomBytes, sm3 } from './crypto'

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

const LICENSE_ID = 1611921764n
const SIGN_KEY = hexBytes('fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304')
const AES_KEY = hexBytes('d31e3718288a1027baab59f146a09a9c')
const AES_IV = hexBytes('ea180a0336ed352fcd24e4d50018ae54')
const MAGIC8 = hexBytes('f2f7fcfff2f7fcff')
const TAIL9 = hexBytes('eafb2cfe8568519154')

function u64(value: bigint): bigint {
  return BigInt.asUintN(64, value)
}

function rol64(value: bigint, bits: number): bigint {
  return u64((u64(value) << BigInt(bits)) | (u64(value) >> BigInt(64 - bits)))
}

function ror64(value: bigint, bits: number): bigint {
  return rol64(value, 64 - bits)
}

function toInteger(value: bigint | number): bigint {
  if (typeof value === 'bigint') return value
  if (!Number.isSafeInteger(value)) throw new TypeError('Safe integer or BigInt required')
  return BigInt(value)
}

function readU64LE(bytes: Uint8Array, offset: number): bigint {
  let value = 0n
  for (let i = 7; i >= 0; i -= 1) {
    value = (value << 8n) | BigInt(bytes[offset + i] ?? 0)
  }
  return value
}

function writeU64LE(bytes: Uint8Array, offset: number, value: bigint): void {
  let current = u64(value)
  for (let i = 0; i < 8; i += 1) {
    bytes[offset + i] = Number(current & 0xffn)
    current >>= 8n
  }
}

function le64(value: bigint): Buffer {
  const out = Buffer.alloc(8)
  writeU64LE(out, 0, u64(value))
  return out
}

function varint(value: bigint | number): Buffer {
  let n = BigInt.asUintN(32, toInteger(value))
  const out: number[] = []
  while (n >= 128n) {
    out.push(Number(n & 127n) | 128)
    n >>= 7n
  }
  out.push(Number(n))
  return Buffer.from(out)
}

function pad16(data: Uint8Array): Buffer {
  const padding = 16 - (data.length % 16)
  return Buffer.concat([data, Buffer.alloc(padding, padding)])
}

function reverseBytes(data: Uint8Array): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) out[i] = data[data.length - 1 - i]
  return out
}

function queryParam(query: string, name: string): string | null {
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '))
    } catch {
      return value
    }
  }
  for (const part of query.split('&')) {
    const at = part.indexOf('=')
    const key = at < 0 ? part : part.slice(0, at)
    if (decode(key) === name) return decode(at < 0 ? '' : part.slice(at + 1))
  }
  return null
}

export class ProtoBuf {
  private parts: Buffer[] = []

  putVarint(tag: number, value: bigint | number): this {
    this.parts.push(varint(BigInt(tag) << 3n), varint(value))
    return this
  }

  putBytes(tag: number, bytes: Uint8Array): this {
    const value = Buffer.from(bytes)
    this.parts.push(varint((BigInt(tag) << 3n) | 2n), varint(value.length), value)
    return this
  }

  putUtf8(tag: number, value: string): this {
    return this.putBytes(tag, Buffer.from(value, 'utf8'))
  }

  putProtobuf(tag: number, value: ProtoBuf): this {
    return this.putBytes(tag, value.toBuf())
  }

  toBuf(): Buffer {
    return Buffer.concat(this.parts)
  }
}

export const Simon = {
  keyExpansion(key: readonly bigint[]): bigint[] {
    if (key.length !== 4) throw new TypeError('Four Simon key words required')
    const expanded = key.map((value) => u64(value))
    for (let i = 4; i < 72; i += 1) {
      let tmp = ror64(expanded[i - 1], 3) ^ expanded[i - 3]
      tmp ^= ror64(tmp, 1)
      const bit = (0x3dc94c3a046d678bn >> BigInt((i - 4) % 62)) & 1n
      expanded.push(u64(u64(~expanded[i - 4]) ^ tmp ^ bit ^ 3n))
    }
    return expanded
  },
  encrypt(left: bigint, right: bigint, key: readonly bigint[]): [bigint, bigint] {
    let x = u64(left)
    let y = u64(right)
    for (const roundKey of Simon.keyExpansion(key)) {
      const previous = y
      y = u64(x ^ (rol64(y, 1) & rol64(y, 8)) ^ rol64(y, 2) ^ roundKey)
      x = previous
    }
    return [x, y]
  },
}

export const Argus = {
  bodyHash(stubHex: string): Buffer {
    if (!stubHex) return sm3(Buffer.alloc(16)).subarray(0, 6)
    const bytes = /^(?:[a-f\d]{2})+$/i.test(stubHex) ? Buffer.from(stubHex, 'hex') : Buffer.alloc(0)
    return sm3(bytes).subarray(0, 6)
  },
  queryHash(query: string): Buffer {
    return sm3(query ? Buffer.from(query, 'utf8') : Buffer.alloc(16)).subarray(0, 6)
  },
  sign(
    query: string,
    stubHex: string,
    ts: bigint | number,
    aid: bigint | number,
    licenseId: bigint | number,
    deviceId: string,
    installId: string,
    randField: bigint | number,
  ): string {
    const aidValue = toInteger(aid) === 0n ? 1967n : toInteger(aid)
    const licenseValue = toInteger(licenseId) === 0n ? LICENSE_ID : toInteger(licenseId)
    const bean = new ProtoBuf()
      .putVarint(1, 1077940818)
      .putVarint(2, 2)
      .putVarint(3, randField)
      .putUtf8(4, String(aidValue))
      .putUtf8(5, deviceId)
      .putUtf8(6, String(licenseValue))
      .putUtf8(7, queryParam(query, 'version_name') || '')
      .putUtf8(8, 'v04.04.05-ov-android')
      .putVarint(9, 134744640)
      .putBytes(10, Buffer.alloc(8))
      .putVarint(11, 0)
      .putVarint(12, toInteger(ts) << 1n)
      .putBytes(13, Argus.bodyHash(stubHex))
      .putBytes(14, Argus.queryHash(query))
      .putProtobuf(
        15,
        new ProtoBuf().putVarint(1, 1).putVarint(2, 1).putVarint(3, 1).putVarint(7, 0xc792eccc),
      )
      .putUtf8(16, installId)
      .putUtf8(20, 'none')
      .putVarint(21, 738)
      .putProtobuf(
        23,
        new ProtoBuf().putUtf8(1, 'NX551J').putVarint(2, 8196).putVarint(4, 0x80e0d800),
      )
      .putVarint(25, 2)
    const protobuf = pad16(bean.toBuf())
    const key = Array.from({ length: 4 }, (_, index) => readU64LE(SIGN_KEY, index * 8))
    const blocks: Buffer[] = []
    for (let at = 0; at < protobuf.length; at += 16) {
      const encrypted = Simon.encrypt(readU64LE(protobuf, at), readU64LE(protobuf, at + 8), key)
      blocks.push(le64(encrypted[0]), le64(encrypted[1]))
    }
    const framed = Buffer.concat([MAGIC8, ...blocks, TAIL9])
    for (let i = 8; i < framed.length; i += 1) framed[i] ^= MAGIC8[i % 8]
    const padded = pad16(Buffer.concat([reverseBytes(framed), Buffer.from('ao', 'ascii')]))
    const cipher = aesCbcEncryptNoPad(AES_KEY, AES_IV, padded)
    return Buffer.concat([Buffer.from('f281', 'hex'), cipher]).toString('base64')
  },
}

export const Ladon = {
  encrypt(ts: bigint | number, licenseId: bigint | number, aid: bigint | number, random: Uint8Array): string {
    if (!random || random.length !== 4) throw new TypeError('Four Ladon random bytes required')
    const aidText = toInteger(aid).toString()
    const digest = md5(Buffer.concat([random, Buffer.from(aidText)])).toString('hex')
    const ascii = Buffer.from(digest, 'ascii')
    const words = Array.from({ length: 4 }, (_, index) => readU64LE(ascii, index * 8))
    const table: bigint[] = [words[0]]
    const queue: bigint[] = words.slice(2)
    let b0 = words[0]
    let b8 = words[1]
    for (let i = 0; i < 34; i += 1) {
      let x8 = u64(ror64(b8, 8) + b0) ^ BigInt(i)
      queue.push(x8)
      x8 ^= rol64(b0, 3)
      table.push(u64(x8))
      b0 = u64(x8)
      b8 = queue.shift() as bigint
    }
    const input = pad16(
      Buffer.from(
        `${toInteger(ts)}-${toInteger(licenseId)}-${aidText}`,
        'ascii',
      ),
    )
    const out = Buffer.alloc(input.length)
    for (let at = 0; at < input.length; at += 16) {
      let a = readU64LE(input, at)
      let b = readU64LE(input, at + 8)
      for (let i = 0; i < 34; i += 1) {
        b = table[i] ^ u64(a + ror64(b, 8))
        a = b ^ rol64(a, 3)
      }
      writeU64LE(out, at, u64(a))
      writeU64LE(out, at + 8, u64(b))
    }
    return Buffer.concat([Buffer.from(random), out]).toString('base64')
  },
}

export interface SignPlayerInput {
  query: string
  body?: Uint8Array | null
  ts: bigint | number
  randField?: number
  ladonRandom?: Uint8Array
}

export function signPlayer(input: SignPlayerInput): Record<string, string> {
  const { query } = input
  const body = input.body || null
  if (typeof query !== 'string' || (body !== null && !(body instanceof Uint8Array))) {
    throw new TypeError('Final query string and raw body required')
  }
  const aidValue = queryParam(query, 'aid')
  let aid = 1967n
  if (aidValue !== null && /^[+-]?\d+$/.test(aidValue)) {
    const candidate = BigInt(aidValue)
    if (candidate >= -(1n << 63n) && candidate < 1n << 63n) aid = candidate
  }
  const timestamp = toInteger(input.ts)
  const stub = body && body.length ? md5(body).toString('hex') : ''
  let randField = input.randField
  if (randField === undefined) randField = randomBytes(4).readInt32LE(0)
  const ladonRandom = input.ladonRandom || randomBytes(4)
  const headers: Record<string, string> = {
    'x-ss-req-ticket': (timestamp * 1000n).toString(),
    'x-khronos': timestamp.toString(),
    'x-ladon': Ladon.encrypt(timestamp, LICENSE_ID, aid, ladonRandom),
    'x-argus': Argus.sign(
      query,
      stub,
      timestamp,
      aid,
      LICENSE_ID,
      queryParam(query, 'device_id') || '',
      '',
      randField,
    ),
  }
  if (stub) headers['x-ss-stub'] = stub
  return headers
}
