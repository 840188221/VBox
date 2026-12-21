// SPDX-License-Identifier: GPL-3.0-only
// Search orchestration: signed App API search with unsigned web fallback,
// preserving the upstream passback/search_id cursor for pagination.
import { APP_HOST_A, PATHS, searchRequest } from '../api/endpoints'
import { parseSearchPage } from '../api/normalize'
import type { SearchCursor, SearchPage } from '../api/types'
import { RECOMMEND_UNSIGNED_UA, signAppRequest } from '../protocol/recommend-sign'
import type { HttpFn } from '../protocol/types'
import { decodeAppRoot, serviceError, type ServiceError } from './app-response'
import { getRecommendIdentity } from './recommend'

export const MAX_SEARCH_PAGES = 12
export const MAX_SEARCH_QUERY_LENGTH = 200

export interface SearchState extends SearchCursor {
  query: string
  unsigned: boolean
  pageCount: number
}

export interface SearchLoadResult {
  page: SearchPage
  state: SearchState
}

export function createSearchState(query = ''): SearchState {
  return {
    query: query.trim(),
    offset: 0,
    passback: '',
    searchId: '',
    unsigned: false,
    pageCount: 0,
  }
}

function normalizeQuery(query: string): string {
  const keyword = String(query ?? '').trim()
  if (!keyword) throw serviceError('搜索关键词不能为空', { code: 'INVALID_SEARCH_QUERY' })
  if (keyword.length > MAX_SEARCH_QUERY_LENGTH) {
    throw serviceError(`搜索关键词过长（最多 ${MAX_SEARCH_QUERY_LENGTH} 字）`, {
      code: 'INVALID_SEARCH_QUERY',
    })
  }
  return keyword
}

function queryParams(keyword: string, state: SearchState): Record<string, string> {
  const offset = Math.max(0, Math.floor(Number(state.offset) || 0))
  return {
    query: keyword,
    tab_name: 'feed',
    search_source: '1',
    offset: String(offset),
    count: '10',
    use_correct: 'true',
    passback: state.passback || '',
    search_id: state.searchId || '',
  }
}

async function requestSigned(
  http: HttpFn,
  keyword: string,
  state: SearchState,
  now: number,
): Promise<SearchPage> {
  const identity = await getRecommendIdentity(http)
  const signed = signAppRequest(
    `${APP_HOST_A}${PATHS.searchTab}`,
    identity,
    queryParams(keyword, state),
    '',
    now,
  )
  const result = await http('GET', signed.url, signed.headers, undefined, 12_000)
  return parseSearchPage(decodeAppRoot(result, '搜索接口'))
}

async function requestUnsigned(
  http: HttpFn,
  keyword: string,
  state: SearchState,
): Promise<SearchPage> {
  const spec = searchRequest(keyword, {
    offset: state.offset,
    passback: state.passback,
    searchId: state.searchId,
  })
  const result = await http(
    'GET',
    spec.url,
    {
      'User-Agent': RECOMMEND_UNSIGNED_UA,
      Accept: 'application/json; charset=utf-8',
    },
    undefined,
    12_000,
  )
  return parseSearchPage(decodeAppRoot(result, '搜索接口'))
}

function terminalHostFailure(error: unknown): boolean {
  const code = (error as Partial<ServiceError> | null)?.code
  return code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED'
}

/** Load a search results page. Pass no state for the first page. */
export async function loadSearchPage(
  http: HttpFn,
  query: string,
  state?: SearchState,
  now = Date.now(),
): Promise<SearchLoadResult> {
  const keyword = normalizeQuery(query)
  const initial: SearchState = state
    ? { ...state, query: keyword }
    : createSearchState(keyword)
  if (initial.pageCount >= MAX_SEARCH_PAGES) {
    throw serviceError('已展示全部搜索结果，请更换关键词后重试。', { code: 'SEARCH_PAGE_LIMIT' })
  }

  let page: SearchPage | null = null
  let usedUnsigned = initial.unsigned
  if (!initial.unsigned) {
    try {
      page = await requestSigned(http, keyword, initial, now)
    } catch (error) {
      if (terminalHostFailure(error)) throw error
      page = null
    }
  }

  if (!page) {
    // Signed registration / request failed or was refused: use the unsigned web search endpoint.
    usedUnsigned = true
    page = await requestUnsigned(http, keyword, initial)
  }

  const nextOffset = Math.max(0, Math.floor(Number(page.nextOffset) || 0))
  if (page.items.length === 0) page.hasMore = false
  if (nextOffset <= Math.max(0, Math.floor(Number(initial.offset) || 0))) page.hasMore = false
  const nextState: SearchState = {
    query: keyword,
    offset: nextOffset,
    passback: page.passback || initial.passback,
    searchId: page.searchId || initial.searchId,
    unsigned: usedUnsigned,
    pageCount: initial.pageCount + 1,
  }
  if (nextState.pageCount >= MAX_SEARCH_PAGES) page.hasMore = false
  return { page, state: nextState }
}
