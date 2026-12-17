// Node-side implementation of the VBox `vbox.crypto` contract for tests and
// opt-in Node probes. Never bundled into the plugin (tests/ is not packaged).
import { Buffer } from 'buffer'
import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto'
import { cbc } from '@noble/ciphers/aes.js'
import { gzipSync as fflateGzipSync, gunzipSync as fflateGunzipSync } from 'fflate'
import { setHostCrypto } from '../src/protocol/host-crypto'

type BytesInput = Uint8Array | ArrayBuffer | string

function asBytes(value: BytesInput): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (typeof value === 'string') return new TextEncoder().encode(value)
  return new Uint8Array(0)
}

function hash(algorithm: string, value: BytesInput): Buffer {
  return Buffer.from(createHash(algorithm).update(asBytes(value)).digest())
}

function gzipSync(data: BytesInput, options?: { level?: number }): Buffer {
  const level = (options && options.level != null ? options.level : 6) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  return Buffer.from(fflateGzipSync(asBytes(data), { level }))
}

function gunzipSync(data: Uint8Array | ArrayBuffer): Buffer {
  return Buffer.from(fflateGunzipSync(asBytes(data)))
}

function aesCbcEncryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  const cipher = cbc(asBytes(key), asBytes(iv), { disablePadding: true })
  return Buffer.from(cipher.encrypt(asBytes(data)))
}

function aesCbcDecryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  const cipher = cbc(asBytes(key), asBytes(iv), { disablePadding: true })
  return Buffer.from(cipher.decrypt(asBytes(data)))
}

function randomBytes(count: number): Buffer {
  const n = Math.max(0, Math.min(1 << 20, Math.floor(Number(count) || 0)))
  return Buffer.from(nodeRandomBytes(n))
}

function base64Encode(data: BytesInput): string {
  return Buffer.from(asBytes(data)).toString('base64')
}

function base64Decode(text: string): Buffer {
  return Buffer.from(String(text == null ? '' : text), 'base64')
}

function hexEncode(data: BytesInput): string {
  return Buffer.from(asBytes(data)).toString('hex')
}

function hexDecode(text: string): Buffer {
  return Buffer.from(String(text == null ? '' : text), 'hex')
}

function uuid(): string {
  const b = randomBytes(16)
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5')
}

function le32(n: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0, 0)
  return b
}

function parseExactJSON<T = unknown>(text: string): T {
  return JSON.parse(
    String(text).replace(
      /"(?:[^"\\]|\\[\s\S])*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g,
      (token) => (/^-?[0-9]{16,}$/.test(token) ? '"' + token + '"' : token),
    ),
  ) as T
}

const nodeHostCrypto = {
  Buffer,
  md5: (data: BytesInput) => hash('md5', data),
  sha256: (data: BytesInput) => hash('sha256', data),
  sha512: (data: BytesInput) => hash('sha512', data),
  sm3: (data: BytesInput) => hash('sm3', data),
  aesCbcEncryptNoPad,
  aesCbcDecryptNoPad,
  gzipSync,
  gunzipSync,
  randomBytes,
  base64Encode,
  base64Decode,
  hexEncode,
  hexDecode,
  uuid,
  le32,
  parseExactJSON,
}

export function installNodeHostCrypto(): void {
  setHostCrypto(nodeHostCrypto as unknown as VBoxCrypto)
}
