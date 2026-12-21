// SPDX-License-Identifier: GPL-3.0-only
// Pure normalization helpers for Hongguo API responses. Every function accepts
// already-parsed JSON (use vbox.crypto.parseExactJSON for raw text) and never
// performs network or DOM access, so the whole module is unit-testable offline.
import type {
  Celebrity,
  CommentItem,
  CommentPage,
  DanmakuItem,
  DanmakuPage,
  Episode,
  FavoriteItem,
  FeedCard,
  FeedFlow,
  FeedPage,
  FeedTab,
  HistoryEntry,
  LikeItem,
  LikePage,
  SearchItem,
  SearchPage,
  SeriesSummary,
  UserProfile,
  UserStats,
  VideoDetail,
  WebsiteProfile,
} from './types'
import { DANMAKU_WINDOW_MS, cleanText } from './endpoints'

type Json = Record<string, any>

export function asObject(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function scalar(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return String(value)
  return ''
}

function str(value: unknown): string {
  return scalar(value).trim()
}

function num(value: unknown): number {
  const text = scalar(value)
  if (!text) return 0
  const n = Number(text)
  return Number.isFinite(n) ? n : 0
}

function bool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = scalar(value).toLowerCase()
  if (text === 'true' || text === '1') return true
  if (text === 'false' || text === '0') return false
  return fallback
}

function hasOwn(obj: Json, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

export function numericId(...values: unknown[]): string {
  for (const value of values) {
    const text = scalar(value).trim()
    if (/^[1-9][0-9]{0,29}$/.test(text)) return text
  }
  return ''
}

function normalizeSecondsToMs(stamp: number): number {
  if (!Number.isFinite(stamp) || stamp <= 0) return 0
  return stamp >= 1 && stamp <= 9_999_999_999 ? Math.floor(stamp * 1000) : Math.floor(stamp)
}

/** Only allow https URLs without user-info; upgrades http and scheme-relative URLs. */
export function safeImageUrl(raw: unknown): string {
  let value = scalar(raw).trim()
  if (!value || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value)) return ''
  value = value.replace(/\\u0026/gi, '&').replace(/&amp;/gi, '&')
  if (value.startsWith('//')) value = 'https:' + value
  else if (/^http:\/\//i.test(value)) value = 'https://' + value.slice(7)
  if (!/^https:\/\//i.test(value)) return ''
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return ''
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    const path = parsed.pathname || ''
    const isKnownHost = /(^|\.)(fqnovelpic\.com|byteimg\.com)$/.test(host)
    const isNovelPic =
      isKnownHost && path.startsWith('/novel-pic/') && path.includes('~')
    const isHeic = /\.heic$/i.test(path)
    const isSignedReadingHost = /-reading-sign\.fqnovelpic\.com$/.test(host)
    // Hongguo covers are often signed HEIC URLs that Chromium cannot decode.
    // Rewrite /novel-pic/ objects to the public JPEG variant; other HEIC URLs
    // are dropped rather than handed to the host image proxy.
    if (isNovelPic && (isHeic || isSignedReadingHost)) {
      return `https://p3-novel.byteimg.com${path.split('~', 1)[0]}~tplv-shrink:640:0.image`
    }
    if (isHeic) return ''
    return parsed.toString()
  } catch {
    return ''
  }
}

function firstTrimmed(nodes: Json[], keys: string[]): string {
  for (const node of nodes) {
    for (const key of keys) {
      const text = scalar(node[key]).trim()
      if (text) return text
    }
  }
  return ''
}

function pickAvatar(nodes: Json[], keys: string[]): string {
  for (const node of nodes) {
    for (const key of keys) {
      const value = node[key]
      if (typeof value === 'string') {
        const safe = safeImageUrl(value)
        if (safe) return safe
      } else if (value && typeof value === 'object') {
        const urls = asArray((value as Json).url_list)
        for (const item of urls) {
          const safe = safeImageUrl(item)
          if (safe) return safe
        }
      }
    }
  }
  return ''
}

function coverTags(value: unknown): string[] {
  const obj = asObject(value)
  if (!obj) return []
  const out: string[] = []
  for (const raw of asArray(obj.cover_tag_info_list)) {
    const tag = asObject(raw)
    const text = tag ? firstTrimmed([tag], ['text', 'content', 'name', 'tag_text', 'title']) : str(raw)
    const clean = cleanText(text, 24)
    if (clean && !out.includes(clean)) out.push(clean)
  }
  return out
}

function parseCategories(schema: unknown): string[] {
  const out: string[] = []
  const push = (name: string) => {
    const clean = cleanText(name, 24)
    if (clean && !out.includes(clean)) out.push(clean)
  }
  if (Array.isArray(schema)) {
    for (const item of schema) {
      const obj = asObject(item)
      if (obj) push(firstTrimmed([obj], ['name', 'category_name', 'title']))
      else push(str(item))
    }
    return out
  }
  const text = scalar(schema)
  if (!text) return out
  try {
    return parseCategories(JSON.parse(text))
  } catch {
    for (const match of text.matchAll(/"name"\s*:\s*"([^"]+)"/g)) push(match[1])
    return out
  }
}

function firstEpisodeVid(video: Json, detail: Json): string {
  let best = ''
  let bestIndex = Number.MAX_SAFE_INTEGER
  const list = asArray(detail.video_list).length ? asArray(detail.video_list) : asArray(video.video_list)
  for (const raw of list) {
    const ep = asObject(raw)
    if (!ep) continue
    const vid = str(ep.vid)
    if (!/^[1-9][0-9]{0,29}$/.test(vid)) continue
    const index = num(ep.vid_index) || Number.MAX_SAFE_INTEGER
    if (!best || (index > 0 && index < bestIndex)) {
      best = vid
      bestIndex = index > 0 ? index : bestIndex
      if (bestIndex === 1) return best
    }
  }
  if (best) return best
  const direct = numericId(video.vid, detail.vid)
  return direct
}

function asRows(value: unknown): Json[] {
  if (Array.isArray(value)) return value.map(asObject).filter((row): row is Json => !!row)
  const obj = asObject(value)
  return obj ? [obj] : []
}

function filterRecord(node: Json): Json | null {
  return (
    asObject(node.rec_filter_info) ??
    asObject(asObject(node.cell_extra_data)?.rec_filter_info) ??
    null
  )
}

function collectFilterIds(node: Json, out: string[]): void {
  const record = filterRecord(node)
  if (record) {
    const id = numericId(record.rec_group_id, record.group_id, record.id)
    if (id && !out.includes(id)) out.push(id)
  }
  for (const child of asRows(node.cell_data)) collectFilterIds(child, out)
  for (const child of asRows(node.video_data)) collectFilterIds(child, out)
  const detail = asObject(node.video_detail)
  if (detail) collectFilterIds(detail, out)
}

export function extractFeedFlow(rootJson: unknown, tab: FeedTab = '16'): FeedFlow | null {
  const root = asObject(rootJson)
  const data = asObject(root?.data)
  if (!data) return null
  const tabs = asArray(data.tab_item)
  const entry =
    (tabs.map(asObject).find((item) => item && str(item.tab_type) === tab) as Json | undefined) ??
    (tabs.length === 0 && asObject(data.cell_view) ? data : null)
  const section = entry ? asObject(entry) : null
  if (!section) return null
  if (hasOwn(section, 'bottom_unlimited') && !bool(section.bottom_unlimited, true)) return null
  if (hasOwn(section, 'client_template') && num(section.client_template) !== 7) return null
  const cells = asRows(section.cell_data)
  const content =
    tab === '16'
      ? cells[0]
      : cells.find((cell) => cardsOf(cell).some((card) => asArray(card.video_data).length > 0))
  if (!content) return null
  const cellId = numericId(content.cell_id_str, content.cell_id)
  const planId = numericId(section.bookstore_id)
  const versionTag = str(section.version_tag)
  if (!cellId || !planId || !versionTag || versionTag.length > 4096) return null
  return { cellId, planId, versionTag }
}

function cardsOf(cell: Json): Json[] {
  return hasOwn(cell, 'cell_data') ? asRows(cell.cell_data) : [cell]
}

export interface FeedParseOptions {
  tab?: FeedTab
  cell?: boolean
  flow?: FeedFlow | null
}

export function parseFeedPage(rootJson: unknown, options: FeedParseOptions = {}): FeedPage {
  const tab = options.tab ?? '16'
  const root = asObject(rootJson)
  if (!root) throw new Error('推荐数据格式异常')
  const code = num(root.code)
  if (hasOwn(root, 'code') && str(root.code) !== '0' && code !== 0) {
    throw new Error(`推荐数据不可用（错误码 ${str(root.code) || code}）`)
  }
  const data = asObject(root.data)
  if (!data) throw new Error('推荐数据格式已变化')
  let sessionId = ''
  let cells: Json[]
  let flow: FeedFlow | null = options.flow ?? null
  if (options.cell) {
    const view = asObject(data.cell_view)
    if (!view) throw new Error('推荐续刷单元缺失')
    const returnedTab = str(view.tab_type) || str(data.tab_type)
    if (returnedTab && returnedTab !== tab) throw new Error('推荐续刷频道不匹配')
    sessionId = str(data.session_id) || str(view.session_id)
    cells = [view]
  } else {
    const tabs = asArray(data.tab_item).map(asObject).filter((item): item is Json => !!item)
    const entry = tabs.find((item) => str(item.tab_type) === tab) ?? null
    if (!entry) throw new Error('推荐频道数据格式已变化')
    sessionId = str(entry.session_id)
    cells = asRows(entry.cell_data)
    try {
      flow = extractFeedFlow(root, tab)
    } catch {
      flow = null
    }
  }
  if (sessionId.length > 4096 || /[\r\n\u0000-\u001f]/.test(sessionId)) {
    throw new Error('推荐会话无效')
  }

  const seen = new Set<string>()
  const items: FeedCard[] = []
  const filterIds: string[] = []
  let served = 0
  for (const cell of cells) {
    collectFilterIds(cell, filterIds)
    const cellShowType = num(cell.show_type)
    for (const card of cardsOf(cell)) {
      collectFilterIds(card, filterIds)
      const showType = num(card.show_type) || cellShowType || 407
      const cardFilter = filterRecord(card)
      const cardRecInfo = str(card.recommend_info)
      for (const rawVideo of asRows(card.video_data)) {
        served++
        const video = rawVideo
        const detail = asObject(video.video_detail) ?? {}
        const id = numericId(detail.series_id, video.series_id, detail.book_id, video.book_id)
        const title = cleanText(
          firstTrimmed([detail], ['series_title']) ||
            firstTrimmed([video], ['series_title', 'book_name', 'title']) ||
            firstTrimmed([detail], ['book_name', 'title']),
          120,
        )
        if (!id || !title || seen.has(id)) continue
        seen.add(id)
        const row = Object.keys(detail).length ? detail : video
        const cover = safeImageUrl(
          firstTrimmed([row], ['series_cover', 'cover']) ||
            firstTrimmed([video], ['series_cover', 'cover']),
        )
        const description = cleanText(
          firstTrimmed([row], ['series_intro', 'video_desc', 'abstract']),
          300,
        )
        const episodeCount = Math.max(0, Math.floor(num(row.episode_cnt)))
        const recFilter = filterRecord(video) ?? filterRecord(detail) ?? cardFilter
        const recGroupId = recFilter ? numericId(recFilter.rec_group_id) : ''
        const groupId =
          numericId(video.recommend_group_id, detail.recommend_group_id, recGroupId) ||
          (tab === '16' ? id : '')
        const contentType = num(row.content_type) || num(video.content_type) || 1
        collectFilterIds(video, filterIds)
        if (detail) collectFilterIds(detail, filterIds)
        items.push({
          id,
          title,
          cover,
          description,
          episodeCount,
          badge: episodeCount > 0 ? `全 ${episodeCount} 集` : '',
          tags: coverTags(row).length ? coverTags(row) : coverTags(video),
          firstEpisodeVid: firstEpisodeVid(video, detail),
          recommendInfo:
            firstTrimmed([video], ['recommend_info']) ||
            firstTrimmed([detail], ['recommend_info']) ||
            cardRecInfo,
          contentType,
          showType,
          groupId,
          filterInfo: recFilter ? JSON.stringify(recFilter) : '',
        })
      }
    }
  }
  let nextOffset: number | null = null
  if (hasOwn(data, 'next_offset') && data.next_offset !== null) {
    const parsedOffset = num(data.next_offset)
    if (Number.isFinite(parsedOffset) && parsedOffset >= 0) nextOffset = Math.floor(parsedOffset)
  }
  return {
    items,
    sessionId,
    served,
    flow,
    filterIds,
    hasMore: Boolean(sessionId && (flow || options.cell || options.flow || items.length > 0)),
    nextOffset,
  }
}

function parseSearchCell(rawCell: unknown): SearchItem | null {
  const cell = asObject(rawCell)
  if (!cell) return null
  const sid = numericId(cell.book_id, cell.search_result_id)
  if (!sid) return null
  const vd = asObject(cell.video_detail) ?? {}
  let vdataRaw: unknown = cell.video_data
  if (Array.isArray(vdataRaw)) vdataRaw = vdataRaw[0]
  const vdata = asObject(vdataRaw) ?? {}
  const inner = asObject(vdata.video_detail) ?? {}
  let episodeCount = num(vd.episode_cnt) || num(vdata.episode_cnt) || num(inner.episode_cnt)
  if (!episodeCount) return null
  const hl = asObject(cell.search_high_light)
  const hlText = str(asObject(hl?.title)?.text)
  const title = cleanText(
    hlText ||
      firstTrimmed([vd], ['series_title']) ||
      firstTrimmed([vdata], ['title']) ||
      firstTrimmed([inner], ['series_title', 'book_name', 'title']),
    120,
  )
  if (!title) return null
  const cover = safeImageUrl(
    firstTrimmed([vdata], ['cover']) || firstTrimmed([inner, vd], ['series_cover', 'cover']),
  )
  const intro = firstTrimmed([inner], ['series_intro']) || firstTrimmed([vd, vdata], ['series_intro', 'video_desc'])
  const score =
    hasOwn(vdata, 'score') ? scalar(vdata.score) : hasOwn(inner, 'score') ? scalar(inner.score) : ''
  return {
    id: sid,
    title,
    cover,
    description: cleanText(intro, 120),
    episodeCount: Math.max(0, Math.floor(episodeCount)),
    badge: episodeCount > 0 ? `全 ${episodeCount} 集` : '',
    tags: coverTags(vdata).length ? coverTags(vdata) : coverTags(inner),
    score,
    playCount: hasOwn(vdata, 'play_cnt') ? num(vdata.play_cnt) : num(inner.series_play_cnt),
    hot: firstTrimmed([vdata], ['rec_text']),
    copyright: firstTrimmed([vdata], ['copyright']),
    vid: numericId(vdata.vid, vdata.video_id, inner.vid),
    duration: num(vdata.duration),
    horizCover: safeImageUrl(vdata.horiz_cover),
  }
}

export function parseSearchPage(rootJson: unknown): SearchPage {
  const root = asObject(rootJson)
  if (!root) return { items: [], nextOffset: 0, passback: '', searchId: '', hasMore: false }
  const tabs = asArray(root.search_tabs).map(asObject).filter((tab): tab is Json => !!tab)
  if (!tabs.length) return { items: [], nextOffset: 0, passback: '', searchId: '', hasMore: false }
  const tab = tabs[0]
  const cells = asArray(tab.data)
  const seen = new Set<string>()
  const items: SearchItem[] = []
  for (const cell of cells) {
    const item = parseSearchCell(cell)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  const nextOffset = hasOwn(tab, 'next_offset') ? num(tab.next_offset) : cells.length
  return {
    items,
    nextOffset: Math.max(0, Math.floor(nextOffset)),
    passback: str(tab.passback),
    searchId: str(tab.search_id),
    hasMore: bool(tab.has_more, false) && cells.length > 0,
  }
}

export function parseVideoDetail(rootJson: unknown, requestedSeriesId = ''): VideoDetail {
  const root = asObject(rootJson)
  if (!root) throw new Error('剧集详情格式异常')
  const code = str(root.code)
  if (code && code !== '0') throw new Error(`剧集详情不可用（错误码 ${code}）`)
  const data = asObject(root.data) ?? {}
  let entry: Json | null = null
  if (requestedSeriesId) {
    entry = asObject(data[requestedSeriesId])
  }
  if (!entry && asObject(data.video_data)) entry = data
  if (!entry) {
    for (const value of Object.values(data)) {
      const candidate = asObject(value)
      if (candidate && asObject(candidate.video_data)) {
        entry = candidate
        break
      }
    }
  }
  if (!entry) throw new Error('剧集详情缺失')
  const vd = asObject(entry.video_data) ?? entry
  const intro = str(vd.series_intro)

  const episodes: Episode[] = []
  for (const raw of asArray(vd.video_list)) {
    const ep = asObject(raw)
    if (!ep) continue
    const vid = numericId(ep.vid, ep.video_id, ep.item_id)
    if (!vid) continue
    let title = str(ep.title)
    if (title && intro && (title === intro || intro.includes(title))) title = ''
    episodes.push({
      vid,
      index: Math.max(0, Math.floor(num(ep.vid_index))),
      title: cleanText(title, 60),
      duration: Math.max(0, num(ep.duration)),
      cover: safeImageUrl(firstTrimmed([ep], ['episode_cover', 'cover'])),
      commentCount: Math.max(0, Math.floor(num(ep.comment_count))),
      diggCount: Math.max(0, Math.floor(num(ep.digged_count))),
    })
  }
  episodes.sort((a, b) => a.index - b.index)

  const celebrities: Celebrity[] = []
  for (const raw of asArray(vd.celebrities)) {
    const c = asObject(raw)
    if (!c) continue
    celebrities.push({
      name: cleanText(str(c.nickname) || str(c.name), 60),
      role: cleanText(str(c.role_name) || str(c.role), 60),
      avatar: safeImageUrl(c.avatar) || safeImageUrl(c.avatar_url),
      intro: cleanText(str(c.intro), 120),
    })
  }

  const seriesId = numericId(vd.series_id, vd.book_id, vd.series_id_str, requestedSeriesId) || requestedSeriesId
  const episodeCount = Math.max(0, Math.floor(num(vd.episode_cnt))) || episodes.length
  const firstCover = episodes.find((ep) => ep.cover)?.cover ?? ''
  const title = cleanText(firstTrimmed([vd], ['series_title', 'book_name', 'title']), 120) || `剧集 ${seriesId}`
  return {
    series: {
      id: seriesId,
      title,
      cover: safeImageUrl(vd.series_cover) || firstCover,
      description: cleanText(intro, 500),
      episodeCount,
      badge: episodeCount > 0 ? `全 ${episodeCount} 集` : '',
      tags: coverTags(vd),
    },
    status: num(vd.series_status) === 1 ? '已完结' : '连载中',
    playCount: Math.max(0, Math.floor(num(vd.series_play_cnt))),
    followedCount: Math.max(0, Math.floor(num(vd.followed_cnt))),
    createTime: Math.max(0, Math.floor(num(vd.create_time))),
    copyright: str(vd.copyright),
    episodes,
    celebrities,
    categories: parseCategories(vd.category_schema),
  }
}

const PROFILE_NAME_KEYS = ['screen_name', 'nickname', 'user_name', 'name']
const PROFILE_AVATAR_KEYS = [
  'avatar_url',
  'avatar_large_url',
  'avatar_large',
  'avatar_medium',
  'avatar_thumb',
  'avatar',
]

function profileNodes(data: Json): Json[] {
  return [data, asObject(data.user), asObject(data.user_info)].filter((item): item is Json => !!item)
}

export function parseWebsiteProfile(rootJson: unknown): WebsiteProfile {
  const root = asObject(rootJson)
  if (!root) return { nickname: '', avatarUrl: '' }
  const data = asObject(root.data) ?? root
  const nodes = profileNodes(data)
  let nickname = ''
  for (const node of nodes) {
    const value = firstTrimmed([node], PROFILE_NAME_KEYS)
    if (value && Array.from(value).length <= 64 && !/[\u0000-\u001f]/.test(value)) {
      nickname = value
      break
    }
  }
  return { nickname, avatarUrl: pickAvatar(nodes, PROFILE_AVATAR_KEYS) }
}

export function parseAppProfile(rootJson: unknown): UserProfile {
  const root = asObject(rootJson)
  const data = asObject(root?.data) ?? {}
  const nodes = profileNodes(data)
  const id = numericId(data.biz_user_id, data.user_id, data.uid, data.user_id_str, data.uid_str, data.sec_uid)
  const nickname =
    firstTrimmed(nodes, ['user_name', 'screen_name', 'nickname', 'name']) || '红果用户'
  return {
    id,
    nickname: cleanText(nickname, 64) || '红果用户',
    avatarUrl: pickAvatar(nodes, PROFILE_AVATAR_KEYS),
  }
}

export function parseUserStats(rootJson: unknown): UserStats {
  const root = asObject(rootJson)
  const data = asObject(root?.data)
  if (!data) return { follows: null, fans: null, likes: null, signature: '' }
  const count = (key: string): number | null => {
    if (!hasOwn(data, key) || data[key] === null || data[key] === undefined) return null
    return Math.max(0, Math.floor(num(data[key])))
  }
  return {
    follows: count('follow_user_num'),
    fans: count('fans_num'),
    likes: count('recv_digg_num'),
    signature: cleanText(str(data.author_desc), 200),
  }
}

function parseProgressRow(row: Json): HistoryEntry | null {
  const seriesId = numericId(row.series_id, row.book_id, row.book_id_str)
  const episodeId = numericId(row.vid, row.item_id, row.episode_id)
  if (!seriesId || !episodeId) return null
  const stamp = normalizeSecondsToMs(num(row.last_watch_time) || num(row.read_timestamp_ms))
  const episodeCount = Math.max(0, Math.floor(num(row.episode_count) || num(row.episode_cnt)))
  const title = cleanText(
    firstTrimmed([row], ['series_title', 'book_name', 'title']) || `剧集 ${seriesId}`,
    120,
  )
  return {
    seriesId,
    seriesTitle: title,
    cover: safeImageUrl(firstTrimmed([row], ['series_cover_url', 'thumb_url', 'series_cover', 'cover'])),
    episodeId,
    episodeIndex: Math.max(0, Math.floor(num(row.vid_index)) - 1),
    episodeCount,
    positionMs: Math.max(0, num(row.current_play_time) || num(row.current_play_position)),
    durationMs: Math.max(0, num(row.current_total_time) || num(row.duration)),
    updatedAt: stamp,
  }
}

function dedupeHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const bySeries = new Map<string, HistoryEntry>()
  for (const entry of entries) {
    const previous = bySeries.get(entry.seriesId)
    if (!previous) {
      bySeries.set(entry.seriesId, entry)
      continue
    }
    // Prefer rows with richer metadata (title/cover/episode count) on equal timestamps.
    const score = (item: HistoryEntry) =>
      (item.updatedAt || 0) * 1_000_000 + (item.episodeCount > 0 ? 1000 : 0) + (item.seriesTitle.startsWith('剧集 ') ? 0 : 100)
    if (score(entry) > score(previous)) bySeries.set(entry.seriesId, entry)
  }
  return Array.from(bySeries.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 50)
}

/** Parse `/reading/bookapi/read_progress/list/v1/` response (rows under data.video_data). */
export function parseHistoryProgress(rootJson: unknown): HistoryEntry[] {
  const root = asObject(rootJson)
  const data = asObject(root?.data) ?? {}
  const rows = asArray(data.video_data)
  if (!rows.length) return []
  const parsed = rows
    .map(asObject)
    .filter((row): row is Json => !!row)
    .map(parseProgressRow)
    .filter((entry): entry is HistoryEntry => !!entry)
  if (!parsed.length) throw new Error('云端历史条目格式已变化')
  return dedupeHistory(parsed)
}

/** Parse `/reading/bookapi/read_history/list/v1/` response (rows under data.data_list). */
export function parseHistoryRecords(rootJson: unknown): HistoryEntry[] {
  const root = asObject(rootJson)
  const data = asObject(root?.data)
  const rows = asArray(data?.data_list).length ? asArray(data?.data_list) : asArray(root?.data_list)
  if (!rows.length) {
    if (data || asArray(root?.data_list).length === 0) return []
    throw new Error('云端观看记录格式已变化')
  }
  const parsed = rows
    .map(asObject)
    .filter((row): row is Json => !!row)
    .filter((row) => !bool(row.is_delete, false))
    .map((row) => {
      const seriesId = numericId(row.book_id_str, row.book_id, row.series_id)
      const episodeId = numericId(row.vid, row.item_id, row.episode_id)
      if (!seriesId || !episodeId) return null
      const stamp = normalizeSecondsToMs(num(row.read_timestamp_ms) || num(row.last_watch_time))
      const episodeCount = Math.max(0, Math.floor(num(row.episode_cnt) || num(row.episode_count)))
      const entry: HistoryEntry = {
        seriesId,
        seriesTitle: cleanText(
          firstTrimmed([row], ['series_title', 'book_name']) || `剧集 ${seriesId}`,
          120,
        ),
        cover: safeImageUrl(firstTrimmed([row], ['series_cover_url', 'thumb_url', 'cover'])),
        episodeId,
        episodeIndex: Math.max(0, Math.floor(num(row.vid_index)) - 1),
        episodeCount,
        positionMs: Math.max(0, num(row.current_play_position) || num(row.current_play_time)),
        durationMs: Math.max(0, num(row.duration) || num(row.current_total_time)),
        updatedAt: stamp,
      }
      return entry
    })
    .filter((entry): entry is HistoryEntry => !!entry)
  if (rows.length > 0 && parsed.length === 0) throw new Error('云端观看记录格式已变化')
  return dedupeHistory(parsed)
}

export interface SeriesDetailRow extends SeriesSummary {
  bookId: string
  category: string
}

/** Parse `/reading/bookapi/multi-detail/v1/` rows keyed by series/book id. */
export function parseMultiDetailRows(rootJson: unknown): Map<string, SeriesDetailRow> {
  const root = asObject(rootJson)
  const rows = asArray(root?.data)
  const out = new Map<string, SeriesDetailRow>()
  for (const raw of rows) {
    const row = asObject(raw)
    if (!row) continue
    const id = numericId(row.book_id, row.series_id, row.book_id_str)
    if (!id) continue
    const count = Math.max(
      0,
      Math.floor(
        num(row.episode_cnt) || num(row.episode_count) || num(row.drama_chapter_number),
      ),
    )
    out.set(id, {
      id,
      bookId: id,
      title: cleanText(firstTrimmed([row], ['book_name', 'series_title', 'title']) || `剧集 ${id}`, 120),
      cover: safeImageUrl(firstTrimmed([row], ['thumb_url', 'series_cover_url', 'series_cover', 'cover'])),
      description: cleanText(firstTrimmed([row], ['abstract', 'series_intro', 'description']), 300),
      episodeCount: count,
      badge: count > 0 ? `全 ${count} 集` : '',
      tags: coverTags(row),
      category: cleanText(str(row.category), 40),
    })
  }
  return out
}

/** Parse the light or detailed video shelf payload. */
export function parseFavorites(rootJson: unknown): FavoriteItem[] {
  const root = asObject(rootJson)
  const code = str(root?.code)
  if (code && code !== '0') throw new Error(`账户收藏不可用（错误码 ${code}）`)
  const data = asObject(root?.data)
  if (!data || !hasOwn(data, 'video_shelf_info')) throw new Error('账户收藏列表格式已变化')
  const rawRows = data.video_shelf_info === null ? [] : asArray(data.video_shelf_info)
  if (data.video_shelf_info !== null && !Array.isArray(data.video_shelf_info)) {
    throw new Error('账户收藏列表格式已变化')
  }
  const out: FavoriteItem[] = []
  for (const raw of rawRows) {
    const row = asObject(raw)
    if (!row) continue
    const video = asObject(row.video_data) ?? row
    const id = numericId(video.series_id, row.series_id, row.book_id, video.book_id)
    if (!id) continue
    const title = cleanText(
      firstTrimmed([row], ['series_title', 'book_name']) ||
        firstTrimmed([video], ['title', 'series_title']) ||
        `剧集 ${id}`,
      120,
    )
    const cover = safeImageUrl(
      firstTrimmed([row], ['series_cover_url']) ||
        firstTrimmed([video], ['series_cover', 'cover', 'cover_url', 'thumb_url']) ||
        firstTrimmed([row], ['thumb_url']),
    )
    const episodeCount = Math.max(
      0,
      Math.floor(num(video.episode_cnt) || num(video.episode_count) || num(row.episode_cnt)),
    )
    const collectedAt = normalizeSecondsToMs(num(row.collect_time) || num(row.last_operate_time))
    out.push({
      id,
      title,
      cover,
      description: cleanText(
        firstTrimmed([row], ['series_intro']) ||
          firstTrimmed([video], ['video_desc', 'abstract', 'description']),
        300,
      ),
      episodeCount,
      badge: episodeCount > 0 ? `全 ${episodeCount} 集` : '',
      tags: coverTags(row).length ? coverTags(row) : coverTags(video),
      collectedAt,
    })
  }
  if (rawRows.length > 0 && out.length === 0) throw new Error('账户收藏条目格式已变化')
  return out.sort((a, b) => b.collectedAt - a.collectedAt).filter((item, i, list) => list.findIndex((x) => x.id === item.id) === i)
}

/** Enrich lightly-populated favorites with multi-detail rows. */
export function enrichFavorites(
  items: FavoriteItem[],
  details: Map<string, SeriesDetailRow>,
): FavoriteItem[] {
  return items.map((item) => {
    const detail = details.get(item.id)
    if (!detail) return item
    return {
      ...item,
      title: item.title.startsWith('剧集 ') ? detail.title : item.title,
      cover: item.cover || detail.cover,
      description: item.description || detail.description,
      episodeCount: item.episodeCount || detail.episodeCount,
      badge: item.badge || detail.badge,
      tags: item.tags.length ? item.tags : detail.tags,
    }
  })
}

export function parseLikesPage(rootJson: unknown): LikePage {
  const root = asObject(rootJson)
  const data = asObject(root?.data) ?? {}
  const rows = asArray(data.mixed_data_list)
  const seen = new Set<string>()
  const items: LikeItem[] = []
  for (const raw of rows) {
    const row = asObject(raw)
    if (!row) continue
    const video = asObject(row.video_data) ?? asObject(row.book_data)
    if (!video) continue
    const detail = asObject(video.video_detail) ?? {}
    const id = numericId(
      detail.series_id_str,
      video.series_id,
      detail.series_id,
      row.series_id,
      row.book_id,
    )
    if (!id || seen.has(id)) continue
    const title = cleanText(
      firstTrimmed([row], ['series_title']) ||
        firstTrimmed([video], ['title', 'book_name']) ||
        firstTrimmed([detail], ['series_title', 'book_name']) ||
        `剧集 ${id}`,
      120,
    )
    const cover = safeImageUrl(
      firstTrimmed([row], ['series_cover_url']) ||
        firstTrimmed([video], ['cover', 'cover_url', 'thumb_url']) ||
        firstTrimmed([detail], ['series_cover']),
    )
    const count = Math.max(
      0,
      Math.floor(num(detail.episode_cnt) || num(video.episode_cnt) || num(row.episode_cnt)),
    )
    const rawAt = num(video.user_digg_timestamp_ms)
    const likedAt = normalizeSecondsToMs(rawAt > 0 ? rawAt : num(video.create_time) || num(row.create_time))
    seen.add(id)
    items.push({
      id,
      title,
      cover,
      description: cleanText(
        firstTrimmed([row], ['series_intro']) ||
          firstTrimmed([video], ['video_desc', 'description']) ||
          firstTrimmed([detail], ['series_intro']),
        300,
      ),
      episodeCount: count,
      badge: count > 0 ? `全 ${count} 集` : '',
      tags: coverTags(detail).length ? coverTags(detail) : coverTags(video),
      likedAt,
    })
  }
  items.sort((a, b) => b.likedAt - a.likedAt)
  return {
    items,
    hasMore: bool(data.has_more, false),
    nextOffset: Math.max(0, Math.floor(num(data.next_offset))),
  }
}

export function extractAvatar(value: unknown): string {
  const obj = asObject(value)
  if (!obj) return typeof value === 'string' ? safeImageUrl(value) : ''
  return pickAvatar([obj], PROFILE_AVATAR_KEYS)
}

function checkCommentResult(root: Json): void {
  const checkCode = (raw: unknown): void => {
    const text = scalar(raw).trim()
    const code = text ? Number(text) : NaN
    if (!Number.isFinite(code)) throw new Error('评论服务未返回有效数据')
    if (code === 1003 || code === 103006) throw new Error('登录会话已失效，请重新登录')
    if (code !== 0) throw new Error(`红果未接受评论请求（错误码 ${code}）`)
  }
  if (hasOwn(root, 'code')) checkCode(root.code)
  const baseResp = asObject(root.BaseResp)
  if (baseResp && hasOwn(baseResp, 'StatusCode')) checkCode(baseResp.StatusCode)
}

function scalarText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return ''
}

function validateCursor(cursor: string): void {
  if (!cursor || cursor.length > 8192 || /[\u0000-\u001f\u007f]/.test(cursor)) {
    throw new Error('评论分页未能继续，请刷新评论')
  }
}

function cursorOffset(cursor: string | null | undefined): number | null {
  if (!cursor) return null
  try {
    const parsed = JSON.parse(cursor)
    const value = Number(asObject(parsed)?.offset)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function parseCommentRow(row: Json, visibleOnly: boolean): CommentItem | null {
  const common = asObject(row.common)
  if (!common) return null
  if (visibleOnly && hasOwn(common, 'status') && scalar(common.status) !== '1') return null
  const rawId = firstTrimmed([row], ['comment_id', 'id'])
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : ''
  const text = str(asObject(common.content)?.text)
  if (!id || !text) return null
  const user = asObject(common.user_info)
  const base = asObject(user?.base_info)
  const author =
    cleanText(firstTrimmed([base ?? {}, user ?? {}], ['user_name', 'screen_name', 'nickname']), 120) ||
    '红果用户'
  const createdRaw = Number(str(common.create_timestamp))
  const createdAt =
    Number.isFinite(createdRaw) && createdRaw >= 1 && createdRaw <= Number.MAX_SAFE_INTEGER / 1000
      ? Math.floor(createdRaw * 1000)
      : null
  return {
    id,
    author,
    avatarUrl: pickAvatar([base ?? {}, user ?? {}], PROFILE_AVATAR_KEYS),
    text: text.slice(0, 2000),
    createdAt,
    likes: Math.max(0, Math.floor(num(asObject(row.stat)?.digg_count))),
  }
}

function scopeId(value: unknown): string {
  const text = scalar(value).trim()
  return text && text !== '0' ? text : ''
}

function matchesId(expected: string, ...values: unknown[]): boolean {
  for (const value of values) {
    const id = scopeId(value)
    if (id) return id === expected
  }
  return true
}

export function parseCommentsPage(
  rootJson: unknown,
  seriesId: string,
  episodeId: string,
  cursor?: string,
): CommentPage {
  const root = asObject(rootJson)
  if (!root) throw new Error('评论服务未返回有效数据')
  checkCommentResult(root)
  const data = asObject(root.data)
  if (!data) throw new Error('评论服务未返回有效数据')
  const info = asObject(data.common_list_info)
  if (!info) throw new Error('评论服务未返回有效数据')
  const rawMore = (
    typeof info.has_more === 'boolean' ? String(info.has_more) : scalar(info.has_more)
  ).toLowerCase()
  let hasMore: boolean
  if (rawMore === 'true' || rawMore === '1') hasMore = true
  else if (rawMore === 'false' || rawMore === '0') hasMore = false
  else throw new Error('评论服务未返回有效数据')

  let rows: unknown[]
  if (Array.isArray(data.data_list)) rows = data.data_list
  else if (!hasMore && str(info.total) === '0' && data.data_list === null) rows = []
  else throw new Error('评论服务未返回有效数据')

  const exact: CommentItem[] = []
  const compatible: CommentItem[] = []
  let hasConflict = false
  for (const rawItem of rows.slice(0, 100)) {
    const item = asObject(rawItem)
    const comment = asObject(item?.comment)
    if (!item || !comment) continue
    const common = asObject(comment.common)
    const expand = asObject(comment.expand)
    const groups = [scopeId(common?.group_id), scopeId(comment.group_id)].filter(Boolean)
    let scope: 'exact' | 'unreported' | 'conflict' = 'unreported'
    if (groups.some((id) => id !== episodeId)) scope = 'conflict'
    else if (groups.length > 0) scope = 'exact'
    else if (!matchesId(seriesId, expand?.book_id, common?.book_id, comment.book_id)) scope = 'conflict'

    const parsed = parseCommentRow(comment, true)
    if (!parsed) continue
    if (scope === 'exact') {
      exact.push(parsed)
      compatible.push(parsed)
    } else if (scope === 'unreported') {
      compatible.push(parsed)
    } else {
      hasConflict = true
    }
  }
  if (hasConflict && exact.length === 0) throw new Error('评论结果与当前分集不一致，请刷新评论')
  const chosen = hasConflict ? exact : compatible
  const seen = new Set<string>()
  const comments = chosen.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
  if (!hasMore) return { comments, nextCursor: null }
  const next = scalarText(info.cursor)
  validateCursor(next)
  const currentOffset = cursorOffset(cursor)
  const nextOffset = cursorOffset(next)
  if (next === cursor || (nextOffset !== null && nextOffset <= (currentOffset ?? 0))) {
    throw new Error('评论分页未能继续，请刷新评论')
  }
  return { comments, nextCursor: next }
}

export function parsePostedComment(
  rootJson: unknown,
  seriesId: string,
  episodeId: string,
): CommentItem | null {
  const root = asObject(rootJson)
  if (!root) throw new Error('评论服务未返回有效数据')
  checkCommentResult(root)
  const data = asObject(root.data)
  const row =
    asObject(data?.comment_info) ??
    asObject(data?.comment) ??
    asObject(root.comment) ??
    data ??
    null
  if (!row) return null
  const common = asObject(row.common)
  const expand = asObject(row.expand)
  const groups = [scopeId(common?.group_id), scopeId(row.group_id)].filter(Boolean)
  if (groups.some((id) => id !== episodeId)) return null
  if (groups.length === 0 && !matchesId(seriesId, expand?.book_id, common?.book_id, row.book_id)) {
    return null
  }
  return parseCommentRow(row, false)
}

export function dedupeDanmaku(rows: DanmakuItem[]): DanmakuItem[] {
  const map = new Map<string, DanmakuItem>()
  for (const row of rows) {
    const key = row.id ? `id:${row.id}` : `anonymous:${row.offsetMs}:${row.text}`
    map.set(key, row)
  }
  return Array.from(map.values()).sort(
    (a, b) => a.offsetMs - b.offsetMs || a.id.localeCompare(b.id) || a.text.localeCompare(b.text),
  )
}

/** Parse the risk-control cooldown embedded in an error message, in milliseconds. */
export function danmakuCooldownMs(message: unknown): number {
  const text = scalar(message)
  if (!text) return 0
  try {
    const detail = asObject(JSON.parse(text))
    if (!detail) return 0
    const min = num(detail.min_ban_time)
    const max = num(detail.max_ban_time)
    const seconds = min > 0 ? min : max
    return Math.max(0, Math.floor(seconds * 1000))
  } catch {
    return 0
  }
}

export function parseDanmakuPage(rootJson: unknown, startMs: number): DanmakuPage {
  const start = Math.max(0, Math.floor(startMs || 0))
  const emptyWindow = (): DanmakuPage => ({
    items: [],
    nextStartMs: start + DANMAKU_WINDOW_MS,
    cursor: '',
    hasMore: false,
  })
  const root = asObject(rootJson)
  if (!root) return emptyWindow()
  const code = num(root.code)
  if (hasOwn(root, 'code') && code !== 0) {
    const detail = firstTrimmed([root], ['message', 'msg'])
    const error = new Error(`弹幕接口暂不可用（错误码 ${str(root.code) || code}）`) as Error & {
      cooldownMs?: number
      code?: number
    }
    error.code = code
    error.cooldownMs = danmakuCooldownMs(detail)
    throw error
  }
  const data = asObject(root.data)
  if (!data) return emptyWindow()
  const items: DanmakuItem[] = []
  for (const raw of asArray(data.data_list)) {
    const item = asObject(raw)
    const comment = asObject(item?.comment)
    if (!comment) continue
    const text = str(asObject(asObject(comment.common)?.content)?.text)
    const expand = asObject(comment.expand)
    const offsetRaw = expand && hasOwn(expand, 'offset_time') ? num(expand.offset_time) : -1
    if (!text || offsetRaw < 0) continue
    items.push({
      id: str(comment.comment_id),
      offsetMs: Math.max(0, Math.floor(offsetRaw)),
      text: text.slice(0, 120),
      diggCount: Math.max(0, Math.floor(num(asObject(comment.stat)?.digg_count))),
    })
  }
  const extra = asObject(data.extra)
  let nextStart = extra && hasOwn(extra, 'next_query_danmaku_list_time')
    ? Math.floor(num(extra.next_query_danmaku_list_time))
    : -1
  if (!Number.isFinite(nextStart) || nextStart <= start) nextStart = start + DANMAKU_WINDOW_MS
  const listInfo = asObject(data.common_list_info)
  return {
    items: dedupeDanmaku(items),
    nextStartMs: nextStart,
    cursor: str(listInfo?.cursor),
    hasMore: bool(listInfo?.has_more, false),
  }
}

/** Merge a multi-detail batch into history rows when names/covers are missing. */
export function enrichHistory(
  entries: HistoryEntry[],
  details: Map<string, SeriesDetailRow>,
): HistoryEntry[] {
  return entries.map((entry) => {
    const detail = details.get(entry.seriesId)
    if (!detail) return entry
    return {
      ...entry,
      seriesTitle: entry.seriesTitle.startsWith('剧集 ') ? detail.title : entry.seriesTitle,
      cover: entry.cover || detail.cover,
      episodeCount: entry.episodeCount || detail.episodeCount,
    }
  })
}
