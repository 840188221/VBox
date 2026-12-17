// SPDX-License-Identifier: GPL-3.0-only
// Access to the VBox host-injected synchronous crypto primitives (`vbox.crypto`).
// Node tests install a compatible provider through `setHostCrypto`.
let override: VBoxCrypto | null | undefined

function readWindowCrypto(): VBoxCrypto | null {
  if (typeof window === 'undefined') return null
  const vbox = window.vbox
  if (!vbox) return null
  try {
    if (typeof vbox.supports === 'function' && !vbox.supports('crypto')) return null
  } catch {
    return null
  }
  const crypto = vbox.crypto
  return crypto && typeof crypto === 'object' ? crypto : null
}

export function setHostCrypto(crypto: VBoxCrypto | null): void {
  override = crypto
}

export function resetHostCryptoOverride(): void {
  override = undefined
}

export function getHostCrypto(): VBoxCrypto {
  const crypto = override !== undefined ? override : readWindowCrypto()
  if (!crypto) {
    throw new Error('vbox.crypto 不可用：当前 VBox 宿主未提供 SDK 加密原语能力')
  }
  return crypto
}

export function hasHostCrypto(): boolean {
  try {
    getHostCrypto()
    return true
  } catch {
    return false
  }
}
