import { Buffer } from './crypto'

export interface ProtocolFailure extends Error {
  code: string
  stage?: string
  status?: number
  retry_after?: number
  network_reason?: string
}

export function failure(stage: string, code: string): never {
  const error = new Error(code) as ProtocolFailure
  error.code = code
  error.stage = stage
  throw error
}

export function createFailure(
  message: string,
  code?: string,
  status?: number,
  stage?: string,
): ProtocolFailure {
  const error = new Error(message) as ProtocolFailure
  error.code = code || 'PROVIDER_ERROR'
  if (status) error.status = status
  if (stage) error.stage = stage
  return error
}

export function asFailure(error: unknown): ProtocolFailure {
  if (error instanceof Error) return error as ProtocolFailure
  const wrapped = new Error(String(error)) as ProtocolFailure
  wrapped.code = 'RESOLVER_SCRIPT_FAILED'
  return wrapped
}

export interface Pair {
  lo: number
  hi: number
}

export function le32(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value >>> 0, 0)
  return out
}

export function rol32(x: number, n: number): number {
  n &= 31
  return n ? ((x << n) | (x >>> (32 - n))) >>> 0 : x >>> 0
}

export function rol8(x: number, n: number): number {
  n &= 7
  return n ? ((x << n) | (x >>> (8 - n))) & 255 : x & 255
}

export function reverse8(x: number): number {
  x &= 255
  let y = 0
  for (let i = 0; i < 8; i++) y |= ((x >>> i) & 1) << (7 - i)
  return y
}

export function pair(lo: number, hi: number): Pair {
  return { lo: lo >>> 0, hi: hi >>> 0 }
}

export function pairReadLE(bytes: Uint8Array, offset: number): Pair {
  const view = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)
  return pair(view.readUInt32LE(offset), view.readUInt32LE(offset + 4))
}

export function pairWriteLE(bytes: Uint8Array, offset: number, value: Pair): void {
  const view = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)
  view.writeUInt32LE(value.lo >>> 0, offset)
  view.writeUInt32LE(value.hi >>> 0, offset + 4)
}

export function pairXor(a: Pair, b: Pair): Pair {
  return pair(a.lo ^ b.lo, a.hi ^ b.hi)
}

export function pairAdd(a: Pair, b: Pair): Pair {
  const lo = (a.lo + b.lo) >>> 0
  return pair(lo, (a.hi + b.hi + (lo < a.lo ? 1 : 0)) >>> 0)
}

export function pairRotl(a: Pair, amount: number): Pair {
  let n = amount & 63
  if (!n) return pair(a.lo, a.hi)
  if (n === 32) return pair(a.hi, a.lo)
  if (n < 32) return pair((a.lo << n) | (a.hi >>> (32 - n)), (a.hi << n) | (a.lo >>> (32 - n)))
  n -= 32
  return pair((a.hi << n) | (a.lo >>> (32 - n)), (a.lo << n) | (a.hi >>> (32 - n)))
}

export function pairRotr(a: Pair, amount: number): Pair {
  return pairRotl(a, 64 - (amount & 63))
}

export function appendVarint(out: number[], value: number): void {
  let n = Math.floor(value)
  while (n > 127) {
    out.push((n & 127) | 128)
    n = Math.floor(n / 128)
  }
  out.push(n & 127)
}
