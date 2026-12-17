// SPDX-License-Identifier: GPL-3.0-only
// VBox host adapters. Every remote request in this plugin goes through
// `window.vbox.net.request`; protocol code only sees the injected `HttpFn`.
import { Buffer } from './protocol/crypto'
import type { ProtocolFailure } from './protocol/errors'
import type { HttpFn, HttpResult } from './protocol/types'

/**
 * Headers the VBox contract forbids plugins from setting. The host rejects
 * requests containing them, so the adapter strips them defensively.
 */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'cookie',
  'content-length',
  'connection',
  'proxy-authorization',
  'transfer-encoding',
  'upgrade',
  'expect',
  'proxy-connection',
])

export function hasVbox(): boolean {
  return typeof window !== 'undefined' && !!window.vbox && typeof window.vbox === 'object'
}

export function getVbox(): VBoxSdk | null {
  return hasVbox() ? window.vbox : null
}

export function sanitizeHeaders(headers: Record<string, string> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  for (const [key, value] of Object.entries(headers)) {
    if (!key) continue
    if (FORBIDDEN_HEADERS.has(key.toLowerCase())) continue
    if (value === undefined || value === null) continue
    out[key] = String(value)
  }
  return out
}

export function clampTimeout(timeoutMs?: number): number {
  const raw = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? timeoutMs : 12000
  return Math.min(60000, Math.max(100, Math.floor(raw)))
}

function responseBytes(data: unknown): Buffer {
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data))
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  }
  if (typeof data === 'string') return Buffer.from(data)
  return Buffer.alloc(0)
}

interface HostErrorShape {
  code?: unknown
  message?: unknown
  name?: unknown
}

/**
 * Convert host/network errors into protocol failures.
 * Timeouts map to `UPSTREAM_TIMEOUT`, permission/allowlist errors are kept
 * verbatim so the UI can explain them, and everything else continues the
 * resolver fallback chain as `RESOLVER_SCRIPT_FAILED`.
 */
export function mapHostFailure(error: unknown, stage = 'network'): ProtocolFailure {
  const source = (error || {}) as HostErrorShape
  const code = typeof source.code === 'string' ? source.code : ''
  const message = typeof source.message === 'string' && source.message ? source.message : ''
  const name = typeof source.name === 'string' ? source.name : ''
  const timeout =
    code === 'E_TIMEOUT' ||
    /timeout|timed out|超时/i.test(message) ||
    /timeout/i.test(name)
  let mapped: string
  if (timeout) mapped = 'UPSTREAM_TIMEOUT'
  else if (code === 'E_NOT_ALLOWED' || code === 'E_PERMISSION_DENIED' || code === 'E_NOT_SUPPORTED') {
    mapped = code
  } else mapped = 'RESOLVER_SCRIPT_FAILED'
  const out = new Error(message || code || mapped) as ProtocolFailure
  out.code = mapped
  out.stage = stage
  return out
}

export function createVboxHttp(vbox: VBoxSdk): HttpFn {
  return async (method, url, headers, body, timeoutMs) => {
    const upperMethod = method.toUpperCase() as VBoxHttpMethod
    const request: VBoxRequest = {
      url,
      method: upperMethod,
      headers: sanitizeHeaders(headers),
      responseType: 'bytes',
      timeoutMs: clampTimeout(timeoutMs),
    }
    if (body && body.length > 0 && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      request.body = body
    }
    let response: VBoxResponse<unknown>
    try {
      response = await vbox.net.request<unknown>(request)
    } catch (error) {
      throw mapHostFailure(error, 'network')
    }
    const responseHeaders: Record<string, string> = {}
    if (response.headers) {
      for (const [key, value] of Object.entries(response.headers)) {
        if (typeof value !== 'string') continue
        const lower = key.toLowerCase()
        // Cookies are managed by the VBox host and must never be surfaced.
        if (lower === 'set-cookie' || lower === 'set-cookie2') continue
        responseHeaders[lower] = value
      }
    }
    const result: HttpResult = {
      status: Number(response.status) || 0,
      body: responseBytes(response.data),
      headers: responseHeaders,
      cookies: {},
      location: responseHeaders['location'] || '',
    }
    const retryAfter = Number(responseHeaders['retry-after'])
    if (Number.isFinite(retryAfter) && retryAfter > 0) result.retry_after = retryAfter
    return result
  }
}
