// SPDX-License-Identifier: GPL-3.0-only
// Account, favorites and likes orchestration. All App API calls are signed
// with the anonymous device identity; the host browser injects any login
// cookies from its isolated jar via the manifest cookieBridge, never JS.
import {
  appProfileRequest,
  appStatsRequest,
  favoriteListRequest,
  favoriteUpdateRequest,
  likesRequest,
  multiDetailRequest,
  seriesLikeActionRequest,
  websiteProfileRequest,
} from '../api/endpoints'
import {
  enrichFavorites,
  parseAppProfile,
  parseFavorites,
  parseLikesPage,
  parseMultiDetailRows,
  parseUserStats,
  parseWebsiteProfile,
} from '../api/normalize'
import type {
  ApiRequestSpec,
  FavoriteItem,
  LikePage,
  SeriesLikeInput,
  UserProfile,
  UserStats,
} from '../api/types'
import { Buffer } from '../protocol/crypto'
import { signAppRequest } from '../protocol/recommend-sign'
import type { HttpFn } from '../protocol/types'
import { decodeAppRoot, serviceError, type ServiceError } from './app-response'
import { getRecommendIdentity } from './recommend'

const APP_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com'
const REQUEST_TIMEOUT_MS = 12_000

function terminalHostFailure(error: unknown): boolean {
  const code = (error as Partial<ServiceError> | null)?.code
  return code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED'
}

export function isAuthExpiredError(error: unknown): boolean {
  const record = error as Partial<ServiceError> | null
  const business = String(record?.businessCode || '')
  if (business === '1003' || business === '103006') return true
  const message = String((error as { message?: unknown } | null)?.message || '')
  return /登录.*(失效|过期)|未登录|请先登录|not\s*login/i.test(message)
}

async function signedAppSpec(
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

/** Load the signed-in user's App profile; fall back to the website profile endpoint. */
export async function loadProfile(http: HttpFn, now = Date.now()): Promise<UserProfile> {
  try {
    const root = await signedAppSpec(http, appProfileRequest(), now, '账号资料接口')
    return parseAppProfile(root)
  } catch (error) {
    if (terminalHostFailure(error)) throw error
    try {
      const spec = websiteProfileRequest()
      const result = await http(
        spec.method,
        spec.url,
        {
          ...(spec.headers || {}),
          Accept: 'application/json, text/javascript',
        },
        undefined,
        REQUEST_TIMEOUT_MS,
      )
      const root = decodeAppRoot(result, '账号资料接口')
      const web = parseWebsiteProfile(root)
      if (!web.nickname && !web.avatarUrl) throw error
      return { id: '', nickname: web.nickname || '红果用户', avatarUrl: web.avatarUrl }
    } catch (fallbackError) {
      if (terminalHostFailure(fallbackError)) throw fallbackError
      throw error
    }
  }
}

export async function loadStats(http: HttpFn, now = Date.now()): Promise<UserStats> {
  const root = await signedAppSpec(http, appStatsRequest(), now, '账号统计接口')
  return parseUserStats(root)
}

/** Load favorites; lightly-populated rows are enriched through multi-detail when possible. */
export async function loadFavorites(http: HttpFn, now = Date.now()): Promise<FavoriteItem[]> {
  const root = await signedAppSpec(http, favoriteListRequest(), now, '收藏列表接口')
  const items = parseFavorites(root)
  if (!items.length) return items
  const needsEnrichment = items.some(
    (item) => item.title.startsWith('剧集 ') || !item.cover || !item.description,
  )
  if (!needsEnrichment) return items
  try {
    const ids = items.slice(0, 50).map((item) => item.id)
    const detailRoot = await signedAppSpec(http, multiDetailRequest(ids), now, '收藏列表接口')
    return enrichFavorites(items, parseMultiDetailRows(detailRoot))
  } catch (error) {
    if (terminalHostFailure(error)) throw error
    return items
  }
}

/** Lightweight favorite-id lookup for reaction buttons. */
export async function loadFavoriteIds(http: HttpFn, now = Date.now()): Promise<Set<string>> {
  const root = await signedAppSpec(http, favoriteListRequest(), now, '收藏列表接口')
  return new Set(parseFavorites(root).map((item) => item.id))
}

export async function loadLikes(
  http: HttpFn,
  offset = 0,
  count = 50,
  now = Date.now(),
): Promise<LikePage> {
  const root = await signedAppSpec(http, likesRequest(offset, count), now, '点赞列表接口')
  return parseLikesPage(root)
}

export async function setFavorite(
  http: HttpFn,
  seriesId: string,
  add: boolean,
  now = Date.now(),
): Promise<void> {
  await signedAppSpec(http, favoriteUpdateRequest(seriesId, add, now), now, '收藏操作')
}

export async function setSeriesLike(
  http: HttpFn,
  input: SeriesLikeInput,
  now = Date.now(),
): Promise<void> {
  await signedAppSpec(http, seriesLikeActionRequest(input), now, '点赞操作')
}
