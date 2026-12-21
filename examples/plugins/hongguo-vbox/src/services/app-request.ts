// SPDX-License-Identifier: GPL-3.0-only
// Shared helper for signed App API requests built from an ApiRequestSpec.
import type { ApiRequestSpec } from '../api/types'
import { Buffer, parseExactJSON } from '../protocol/crypto'
import { signAppRequest } from '../protocol/recommend-sign'
import type { HttpFn, HttpResult } from '../protocol/types'
import { decodeAppRoot, serviceError, type ServiceError } from './app-response'
import { getRecommendIdentity } from './recommend'

const APP_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com'
const REQUEST_TIMEOUT_MS = 12_000

export function terminalHostFailure(error: unknown): boolean {
  const code = (error as Partial<ServiceError> | null)?.code
  return code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED'
}

async function sendSignedApp(
  http: HttpFn,
  spec: ApiRequestSpec,
  now: number,
  label: string,
): Promise<HttpResult> {
  let parsed: URL
  try {
    parsed = new URL(spec.url)
  } catch {
    throw serviceError(`${label}地址无效`)
  }
  if (parsed.origin !== APP_ORIGIN) throw serviceError(`${label}地址不受支持`)
  const params: Record<string, string> = {}
  parsed.searchParams.forEach((value, key) => {
    params[key] = value
  })
  const identity = await getRecommendIdentity(http)
  const signed = signAppRequest(
    `${APP_ORIGIN}${parsed.pathname}`,
    identity,
    params,
    spec.body || '',
    now,
  )
  const method = spec.method.toUpperCase()
  const bodyBytes = spec.body ? Buffer.from(spec.body) : undefined
  const extraHeaders: Record<string, string> = {}
  for (const [key, value] of Object.entries(spec.headers || {})) {
    if (key.toLowerCase() === 'content-type') continue
    extraHeaders[key] = value
  }
  const headers = { ...extraHeaders, ...signed.headers }
  return http(method, signed.url, headers, bodyBytes, REQUEST_TIMEOUT_MS)
}

/** Convert an App endpoint spec into a signed request and return its validated JSON root. */
export async function signedAppSpec(
  http: HttpFn,
  spec: ApiRequestSpec,
  now: number,
  label: string,
): Promise<any> {
  const result = await sendSignedApp(http, spec, now, label)
  return decodeAppRoot(result, label)
}

/**
 * Convert an App endpoint spec into a signed request and return the parsed root
 * without a top-level non-zero code check. Used by services whose own parsers
 * interpret business errors (comments auth/expiry, danmaku cooldown messages).
 */
export async function signedAppJson(
  http: HttpFn,
  spec: ApiRequestSpec,
  now: number,
  label: string,
): Promise<any> {
  const result = await sendSignedApp(http, spec, now, label)
  if (result.status !== 200) {
    throw serviceError(`${label}返回 HTTP ${result.status}`, { httpStatus: result.status })
  }
  if (!result.body || result.body.length === 0) {
    throw serviceError(`${label}返回空响应`, { empty: true })
  }
  let root: any
  try {
    root = parseExactJSON(result.body.toString('utf8'))
  } catch {
    throw serviceError(`${label}数据格式异常`)
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw serviceError(`${label}数据格式异常`)
  }
  return root
}
