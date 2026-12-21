// SPDX-License-Identifier: GPL-3.0-only
// Recommendation feed orchestration (identity registration, signed request,
// host rotation and unsigned fallback) built on the M0 API contract layer.
import {
  APP_HOST_A,
  APP_HOST_HL,
  PATHS,
  feedCellParams,
  feedEntryParams,
} from '../api/endpoints'
import { parseFeedPage } from '../api/normalize'
import type { FeedFlow, FeedPage, FeedTab } from '../api/types'
import { parseExactJSON, uuid } from '../protocol/crypto'
import * as official from '../protocol/official-playback'
import {
  RECOMMEND_UNSIGNED_UA,
  signRecommendation,
} from '../protocol/recommend-sign'
import type { HttpFn, HttpResult } from '../protocol/types'

export const FEED_HOSTS = [APP_HOST_A, APP_HOST_HL, 'https://api5-normal-lf.fqnovel.com']
const REQUEST_TIMEOUT_MS = 12_000
export const MAX_FEED_PAGES = 12

export interface FeedRequestState {
  host: string
  unsigned: boolean
  flow: FeedFlow | null
  filterIds: string[]
  offset: number
  sessionId: string
  sessionUuid: string
  /** Number of successful pages loaded in the current round. */
  pageCount: number
}

export interface FeedLoadResult {
  page: FeedPage
  state: FeedRequestState
}

interface FeedError extends Error {
  code?: string
  empty?: boolean
  httpStatus?: number
  businessCode?: string
}

let identityPromise: Promise<official.OfficialIdentity> | null = null
let memoryIdentity: official.OfficialIdentity | null = null

const IDENTITY_STORAGE_KEY = 'hongguo.identity.v1'

function getIdentityStorage(): VBoxStorage | null {
  try {
    if (typeof window === 'undefined') return null
    const storage = window.vbox?.storage
    if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') return null
    return storage
  } catch {
    return null
  }
}

function parseStoredIdentity(raw: unknown): official.OfficialIdentity | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (value.version !== 1) return null
  const deviceID = typeof value.deviceID === 'string' ? value.deviceID : ''
  const installID = typeof value.installID === 'string' ? value.installID : ''
  const cdid = typeof value.cdid === 'string' ? value.cdid : ''
  const egdi = typeof value.egdi === 'string' ? value.egdi : ''
  if (!/^[0-9]{1,32}$/.test(deviceID) || !/[1-9]/.test(deviceID)) return null
  if (!/^[0-9]{1,32}$/.test(installID) || !/[1-9]/.test(installID)) return null
  if (!cdid || cdid.length > 128) return null
  if (egdi.length > 8192) return null
  return { deviceID, installID, cdid, egdi }
}

async function readStoredIdentity(): Promise<official.OfficialIdentity | null> {
  const storage = getIdentityStorage()
  if (!storage) return null
  try {
    return parseStoredIdentity(await storage.get<unknown>(IDENTITY_STORAGE_KEY))
  } catch {
    return null
  }
}

async function saveStoredIdentity(identity: official.OfficialIdentity): Promise<void> {
  const storage = getIdentityStorage()
  if (!storage) return
  try {
    await storage.set(IDENTITY_STORAGE_KEY, {
      version: 1,
      deviceID: identity.deviceID,
      installID: identity.installID,
      cdid: identity.cdid,
      egdi: identity.egdi,
    })
  } catch {
    // Persistence is best effort; the identity still works for this page session.
  }
}

/** Reset cached anonymous recommendation identity (used after fatal signed refusals / tests). */
export function resetRecommendIdentity(): void {
  identityPromise = null
  memoryIdentity = null
}

/** Clear the cached and persisted anonymous identity (used on account logout). */
export async function clearRecommendIdentity(): Promise<void> {
  resetRecommendIdentity()
  const storage = getIdentityStorage()
  if (!storage || typeof storage.remove !== 'function') return
  try {
    await storage.remove(IDENTITY_STORAGE_KEY)
  } catch {
    // Ignore storage removal failures; a fresh identity will be attempted next time.
  }
}

export function getRecommendIdentity(http: HttpFn): Promise<official.OfficialIdentity> {
  if (memoryIdentity) return Promise.resolve(memoryIdentity)
  if (!identityPromise) {
    identityPromise = (async () => {
      const stored = await readStoredIdentity()
      if (stored) {
        memoryIdentity = stored
        return stored
      }
      const identity = await official.register(http)
      memoryIdentity = identity
      await saveStoredIdentity(identity)
      return identity
    })().catch((error) => {
      identityPromise = null
      memoryIdentity = null
      throw error
    })
  }
  return identityPromise
}

export function createFeedState(): FeedRequestState {
  return {
    host: APP_HOST_A,
    unsigned: false,
    flow: null,
    filterIds: [],
    offset: 0,
    sessionId: '',
    sessionUuid: uuid(),
    pageCount: 0,
  }
}

function feedError(message: string, fields: Partial<FeedError> = {}): FeedError {
  const error = new Error(message) as FeedError
  Object.assign(error, fields)
  return error
}

function queryString(values: Record<string, string>): string {
  return Object.keys(values)
    .filter((key) => values[key] !== undefined && values[key] !== null && values[key] !== '')
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(values[key])}`)
    .join('&')
}

function decodeRoot(result: HttpResult): any {
  if (result.status !== 200) {
    throw feedError(`推荐接口返回 HTTP ${result.status}`, { httpStatus: result.status })
  }
  if (!result.body || result.body.length === 0) {
    throw feedError('推荐接口返回空响应', { empty: true })
  }
  let root: any
  try {
    root = parseExactJSON(result.body.toString('utf8'))
  } catch {
    throw feedError('推荐数据格式异常')
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw feedError('推荐数据格式异常')
  }
  const code = Number(root.code)
  if (Number.isFinite(code) && code !== 0) {
    if (code === 110) {
      throw feedError('签名请求被拒绝', { code: 'FEED_UNSIGNED_REQUIRED', businessCode: '110' })
    }
    throw feedError(`推荐数据不可用（错误码 ${String(root.code)}）`, {
      businessCode: String(root.code),
    })
  }
  return root
}

function mergeFilterIds(current: string[], incoming: string[]): string[] {
  const out = current.slice()
  for (const id of incoming) {
    if (!/^[1-9][0-9]{0,29}$/.test(id) || out.includes(id)) continue
    out.push(id)
  }
  return out.slice(-240)
}

function orderedHosts(start: string): string[] {
  const index = FEED_HOSTS.indexOf(start)
  if (index <= 0) return FEED_HOSTS.slice()
  return FEED_HOSTS.slice(index).concat(FEED_HOSTS.slice(0, index))
}

interface RequestContext {
  http: HttpFn
  tab: FeedTab
  state: FeedRequestState
  mode: 'entry' | 'cell'
  now: number
}

async function requestSigned(
  ctx: RequestContext,
  identity: official.OfficialIdentity,
  host: string,
): Promise<any> {
  const path = ctx.mode === 'cell' ? PATHS.feedCell : PATHS.feedEntry
  const params =
    ctx.mode === 'cell' && ctx.state.flow
      ? feedCellParams(ctx.state.flow, ctx.state.filterIds)
      : feedEntryParams(ctx.tab, ctx.state, ctx.now)
  const signed = signRecommendation(`${host}${path}`, identity, params, ctx.now)
  const result = await ctx.http('GET', signed.url, signed.headers, undefined, REQUEST_TIMEOUT_MS)
  return decodeRoot(result)
}

async function requestUnsigned(ctx: RequestContext, host: string): Promise<any> {
  const path = ctx.mode === 'cell' ? PATHS.feedCell : PATHS.feedEntry
  const params =
    ctx.mode === 'cell' && ctx.state.flow
      ? { ...feedCellParams(ctx.state.flow, ctx.state.filterIds), _rticket: String(ctx.now) }
      : feedEntryParams(ctx.tab, ctx.state, ctx.now)
  const url = `${host}${path}?${queryString(params)}`
  const headers: Record<string, string> = {
    'User-Agent': RECOMMEND_UNSIGNED_UA,
    Accept: 'application/json; charset=utf-8',
  }
  const result = await ctx.http('GET', url, headers, undefined, REQUEST_TIMEOUT_MS)
  return decodeRoot(result)
}

function buildPage(root: any, ctx: RequestContext): FeedPage {
  const cell = ctx.mode === 'cell'
  const page = parseFeedPage(root, { tab: ctx.tab, cell, flow: ctx.state.flow })
  const pages = ctx.state.pageCount + 1
  if (cell) {
    const progressed =
      page.nextOffset === null || page.nextOffset > ctx.state.offset || ctx.state.offset === 0
    page.hasMore = page.items.length > 0 && progressed && pages < MAX_FEED_PAGES
  } else {
    page.hasMore = Boolean(page.sessionId || page.flow || page.items.length > 0) && pages < MAX_FEED_PAGES
  }
  return page
}

function advanceState(state: FeedRequestState, page: FeedPage, host: string, unsigned: boolean, mode: 'entry' | 'cell'): FeedRequestState {
  const next: FeedRequestState = {
    ...state,
    host,
    unsigned,
    pageCount: state.pageCount + 1,
    filterIds: mergeFilterIds(state.filterIds, page.filterIds),
    sessionId: page.sessionId || state.sessionId,
  }
  if (mode === 'cell') {
    if (page.flow) next.flow = page.flow
    if (page.nextOffset !== null) next.offset = page.nextOffset
    else next.offset = state.offset
  } else if (page.flow) {
    next.flow = page.flow
    next.offset = 0
  } else {
    next.flow = null
    next.offset = state.offset + Math.max(1, page.served || page.items.length)
  }
  return next
}

async function requestFeed(
  http: HttpFn,
  tab: FeedTab,
  initial: FeedRequestState,
  mode: 'entry' | 'cell',
  now = Date.now(),
): Promise<FeedLoadResult> {
  let state: FeedRequestState = { ...initial }
  let identity: official.OfficialIdentity | null = null
  if (!state.unsigned) {
    try {
      identity = await getRecommendIdentity(http)
    } catch {
      identity = null
      state.unsigned = true
    }
  }

  const failureRef: { current: FeedError | null } = { current: null }
  let signedRefused = false
  const tryHosts = async (unsigned: boolean) => {
    const hosts = orderedHosts(state.host)
    for (const host of hosts) {
      const ctx: RequestContext = { http, tab, state: { ...state, host, unsigned }, mode, now }
      try {
        const root = unsigned || !identity ? await requestUnsigned(ctx, host) : await requestSigned(ctx, identity, host)
        const page = buildPage(root, ctx)
        return { root, page, host, unsigned: unsigned || !identity }
      } catch (error) {
        const failure = error as FeedError
        failureRef.current = failure
        if (failure.code === 'FEED_UNSIGNED_REQUIRED') {
          signedRefused = true
          return null
        }
        if (failure.businessCode || failure.httpStatus) {
          // Business/HTTP refusal: host rotation is still safe for entry; cell falls through to next host too.
          continue
        }
        // Empty response or network error: try the next host.
      }
    }
    return null
  }

  let found = identity && !state.unsigned ? await tryHosts(false) : null
  if (!found && mode === 'entry' && (signedRefused || identity) && !state.unsigned) {
    // Signed requests rejected / silently dropped: switch this round back to the unsigned form.
    state = { ...state, unsigned: true, offset: 0, flow: null, sessionId: '' }
    found = await tryHosts(true)
  } else if (!found && state.unsigned) {
    found = await tryHosts(true)
  }
  if (!found) {
    const lastError = failureRef.current
    if (lastError) {
      const message =
        lastError.businessCode && lastError.code !== 'FEED_UNSIGNED_REQUIRED'
          ? lastError.message
          : '推荐接口暂无数据，可能触发站点风控或接口调整，请稍后重试'
      throw feedError(message, lastError)
    }
    throw feedError('推荐接口暂无数据，请稍后重试')
  }
  const nextState = advanceState(state, found.page, found.host, found.unsigned, mode)
  if (found.unsigned) nextState.unsigned = true
  return { page: found.page, state: nextState }
}

/** Load the first/next entry page for a feed tab. Pass no state for a fresh round. */
export function loadFeedEntry(
  http: HttpFn,
  tab: FeedTab,
  state?: FeedRequestState,
  now = Date.now(),
): Promise<FeedLoadResult> {
  const initial = state ? { ...state, flow: null } : createFeedState()
  return requestFeed(http, tab, initial, 'entry', now)
}

/** Load the next page using the server continuation flow (or entry offset when no flow). */
export function loadFeedMore(
  http: HttpFn,
  tab: FeedTab,
  state: FeedRequestState,
  now = Date.now(),
): Promise<FeedLoadResult> {
  return requestFeed(http, tab, state, state.flow ? 'cell' : 'entry', now)
}
