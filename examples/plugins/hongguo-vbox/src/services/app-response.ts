// SPDX-License-Identifier: GPL-3.0-only
// Shared decoding / error helpers for App API service calls.
import { parseExactJSON } from '../protocol/crypto'
import type { HttpResult } from '../protocol/types'

export interface ServiceError extends Error {
  code?: string
  empty?: boolean
  httpStatus?: number
  businessCode?: string
}

export function serviceError(message: string, fields: Partial<ServiceError> = {}): ServiceError {
  const error = new Error(message) as ServiceError
  Object.assign(error, fields)
  return error
}

/** Validate an App API response envelope and return the parsed JSON root. */
export function decodeAppRoot(result: HttpResult, label: string): any {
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
  const code = Number(root.code)
  if (Number.isFinite(code) && code !== 0) {
    throw serviceError(`${label}返回业务错误（错误码 ${String(root.code)}）`, {
      businessCode: String(root.code),
      code: code === 110 ? 'APP_SIGNED_REQUIRED' : 'APP_BUSINESS_ERROR',
    })
  }
  return root
}

/** Validate a write/action response that may use either `code` or `BaseResp.StatusCode`. */
export function assertActionAccepted(rootJson: unknown, label: string): void {
  const root = (rootJson && typeof rootJson === 'object' ? rootJson : {}) as Record<string, any>
  const codes: unknown[] = []
  if (Object.prototype.hasOwnProperty.call(root, 'code')) codes.push(root.code)
  const base = root.BaseResp ?? root.base_resp
  if (base && typeof base === 'object') {
    if (Object.prototype.hasOwnProperty.call(base, 'StatusCode')) codes.push(base.StatusCode)
    else if (Object.prototype.hasOwnProperty.call(base, 'status_code')) codes.push(base.status_code)
  }
  for (const raw of codes) {
    if (raw === undefined || raw === null || raw === '') continue
    const code = Number(raw)
    if (!Number.isFinite(code) || code === 0) continue
    if (code === 1003 || code === 103006) {
      throw serviceError('登录会话已失效，请重新登录', {
        businessCode: String(code),
        code: 'APP_BUSINESS_ERROR',
      })
    }
    throw serviceError(`${label}失败（错误码 ${String(raw)}）`, {
      businessCode: String(raw),
      code: 'APP_BUSINESS_ERROR',
    })
  }
}

/** Friendly UI message for service errors raised by search / detail calls. */
export function friendlyServiceError(error: unknown, fallback: string): string {
  const record = (error || {}) as Partial<ServiceError> & { message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED') {
    return '网络请求被宿主拒绝，请确认已授予 net 权限并更新 net 白名单。'
  }
  if (code === 'UPSTREAM_TIMEOUT' || code === 'E_TIMEOUT') return '请求超时，请检查网络后重试。'
  if (code === 'E_NETWORK') return '网络请求失败，请检查网络后重试。'
  if (record.empty) return '接口返回空响应，可能触发站点风控或接口调整，请稍后重试。'
  if (record.httpStatus) return `接口暂时不可用（HTTP ${record.httpStatus}），请稍后重试。`
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  return message || fallback
}
