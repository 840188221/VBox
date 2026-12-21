// SPDX-License-Identifier: GPL-3.0-only
// Shared helper for signed App API requests built from an ApiRequestSpec.
import type { ApiRequestSpec } from '../api/types'
import { Buffer } from '../protocol/crypto'
import { signAppRequest } from '../protocol/recommend-sign'
import type { HttpFn } from '../protocol/types'
import { decodeAppRoot, serviceError, type ServiceError } from './app-response'
import { getRecommendIdentity } from './recommend'

const APP_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com'
const REQUEST_TIMEOUT_MS = 12_000

export function terminalHostFailure(error: unknown): boolean {
  const code = (error as Partial<ServiceError> | null)?.code
  return code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED'
}

/** Convert an App endpoint spec into a signed request and return its decoded JSON root. */
export async function signedAppSpec(
  http: HttpFn,
  spec: ApiRequestSpec,
  now: number,
  label: string,
): Promise<any> {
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
  const result = await http(method, signed.url, signed.headers, bodyBytes, REQUEST_TIMEOUT_MS)
  return decodeAppRoot(result, label)
}
