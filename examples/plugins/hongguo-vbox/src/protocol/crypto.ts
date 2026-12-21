// SPDX-License-Identifier: GPL-3.0-only
// Protocol crypto facade backed by the VBox SDK `vbox.crypto` primitives.
// The host injects the synchronous implementation before plugin modules run;
// Node tests provide an equivalent implementation via `setHostCrypto`.
import { getHostCrypto } from './host-crypto'

export type Buffer = VBoxCryptoBuffer

function bufferCtor(): VBoxCryptoBufferConstructor {
  return getHostCrypto().Buffer
}

// Resolve lazily so importing protocol modules on a host without `vbox.crypto`
// still renders the plugin page (the UI checks the capability before resolving).
export const Buffer: VBoxCryptoBufferConstructor = new Proxy({} as VBoxCryptoBufferConstructor, {
  get(_target, prop) {
    const ctor = bufferCtor() as unknown as Record<PropertyKey, unknown>
    const value = ctor[prop]
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(ctor) : value
  },
})

export function md5(data: Uint8Array | ArrayBuffer | string): Buffer {
  return getHostCrypto().md5(data)
}

export function sha512(data: Uint8Array | ArrayBuffer | string): Buffer {
  return getHostCrypto().sha512(data)
}

export function aesCbcEncryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  return getHostCrypto().aesCbcEncryptNoPad(key, iv, data)
}

export function aesCbcDecryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  return getHostCrypto().aesCbcDecryptNoPad(key, iv, data)
}

export function gzipSync(
  data: Uint8Array | ArrayBuffer | string,
  options?: { level?: number },
): Buffer {
  return getHostCrypto().gzipSync(data, options)
}

export function gunzipSync(data: Uint8Array | ArrayBuffer): Buffer {
  return getHostCrypto().gunzipSync(data)
}

export function randomBytes(count: number): Buffer {
  return getHostCrypto().randomBytes(count)
}

export type RandomSource = (count: number) => Buffer

export function random32(random: RandomSource = randomBytes): number {
  return random(4).readUInt32LE(0)
}

export function sm3(data: Uint8Array | ArrayBuffer | string): Buffer {
  return getHostCrypto().sm3(data)
}

export function uuid(): string {
  return getHostCrypto().uuid()
}

export function le32(value: number): Buffer {
  return getHostCrypto().le32(value)
}

export function base64Encode(data: Uint8Array | ArrayBuffer | string): string {
  return getHostCrypto().base64Encode(data)
}

export function parseExactJSON<T = any>(text: string): T {
  return getHostCrypto().parseExactJSON<T>(text)
}
