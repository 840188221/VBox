<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Immersive short-drama feed: full-bleed embedded playback, vertical swipe
// between recommended dramas, category cover walls, inline episode switching,
// comments/danmaku drawer and host video filters.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from '../components/AppIcon.vue'
import CommentDrawer from '../components/CommentDrawer.vue'
import EpisodeSheet from '../components/EpisodeSheet.vue'
import FilterPanel from '../components/FilterPanel.vue'
import MediaCover from '../components/MediaCover.vue'
import type { DanmakuItem, Episode, FeedCard, FeedTab, VideoDetail } from '../api/types'
import { formatDuration, friendlyError } from '../format'
import type { HttpFn, PlaybackOption } from '../protocol/types'
import { createResolver, type Resolver } from '../protocol/resolver'
import {
  isAuthExpiredError,
  loadFavoriteIds,
  loadLikes,
  setFavorite,
  setSeriesLike,
} from '../services/account'
import { friendlyServiceError } from '../services/app-response'
import { loadDanmakuWindow } from '../services/danmaku'
import { loadVideoDetail } from '../services/detail'
import {
  MAX_FEED_PAGES,
  getRecommendIdentity,
  loadFeedEntry,
  loadFeedMore,
  type FeedRequestState,
} from '../services/recommend'
import {
  persistWatchRecord,
  pickResumeEpisode,
  resolveResumePoint,
} from '../services/watch-history'
import { createVboxHttp, getVbox } from '../vbox-client'

interface TabDescriptor {
  key: FeedTab
  label: string
}

interface TabState {
  items: FeedCard[]
  request: FeedRequestState | null
  loading: boolean
  loadingMore: boolean
  loaded: boolean
  hasMore: boolean
  error: string
  moreError: string
  pages: number
  token: number
}

interface DirectResume {
  id: string
  vid: string
  startSec: number
}

const props = withDefaults(
  defineProps<{
    playId?: string
    playVid?: string
    playStart?: string
    initialTab?: string
    requestKey?: string
  }>(),
  { playId: '', playVid: '', playStart: '', initialTab: '', requestKey: '' },
)

const TABS: TabDescriptor[] = [
  { key: '16', label: '推荐' },
  { key: '39', label: '真人剧' },
  { key: '36', label: '漫剧' },
]

const vbox = getVbox()
const available = !!vbox

function supports(capability: string): boolean {
  if (!vbox) return false
  try {
    return vbox.supports(capability)
  } catch {
    return false
  }
}

const caps = {
  net: available && supports('net'),
  crypto: available && !!vbox?.crypto && supports('crypto'),
  media: available && supports('media.image'),
  player: available && (supports('player.overlay') || supports('player.embed')),
  embed: available && supports('player.embed'),
  auth: available && supports('auth.login') && !!vbox?.auth,
}

const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null
const resolver: Resolver | null =
  http && caps.crypto
    ? createResolver(http, { identity: () => getRecommendIdentity(http) })
    : null
const feedReady = computed(() => !!http && caps.crypto && !!resolver)

function newTabState(): TabState {
  return {
    items: [],
    request: null,
    loading: false,
    loadingMore: false,
    loaded: false,
    hasMore: true,
    error: '',
    moreError: '',
    pages: 0,
    token: 0,
  }
}

function initialTab(): FeedTab {
  const raw = String(props.initialTab || '')
  return raw === '39' || raw === '36' ? raw : '16'
}

const activeTab = ref<FeedTab>(initialTab())
const tabStates = reactive<Record<FeedTab, TabState>>({
  '16': newTabState(),
  '39': newTabState(),
  '36': newTabState(),
})

const recommendIndex = ref(0)
const categoryQueue = ref<FeedCard[]>([])
const categoryIndex = ref(0)
const categoryPlaying = ref(false)
let pendingDirect: DirectResume | null = null

const feedVisible = computed(() => activeTab.value === '16' || categoryPlaying.value)
const activeCoverItems = computed(() =>
  activeTab.value === '16' ? [] : tabStates[activeTab.value].items,
)
const activeCoverState = computed(() => tabStates[activeTab.value])
const displayQueue = computed<FeedCard[]>(() =>
  activeTab.value === '16' ? tabStates['16'].items : categoryQueue.value,
)
const displayIndex = computed(() => (activeTab.value === '16' ? recommendIndex.value : categoryIndex.value))
const currentCard = computed<FeedCard | null>(() => displayQueue.value[displayIndex.value] || null)


/* ---------------- detail / options caches ---------------- */

const detailCache = new Map<string, VideoDetail>()
const detailPending = new Map<string, Promise<VideoDetail>>()
const optionCache = new Map<string, PlaybackOption[]>()
const optionPending = new Map<string, Promise<PlaybackOption[]>>()

async function getDetail(seriesId: string): Promise<VideoDetail> {
  const cached = detailCache.get(seriesId)
  if (cached) return cached
  const pending = detailPending.get(seriesId)
  if (pending) return pending
  if (!http) throw new Error('当前 VBox 缺少网络能力')
  const promise = loadVideoDetail(http, seriesId, Date.now())
    .then((result) => {
      detailCache.set(seriesId, result.detail)
      detailPending.delete(seriesId)
      return result.detail
    })
    .catch((error) => {
      detailPending.delete(seriesId)
      throw error
    })
  detailPending.set(seriesId, promise)
  return promise
}

async function getOptions(vid: string): Promise<PlaybackOption[]> {
  const cached = optionCache.get(vid)
  if (cached) return cached
  const pending = optionPending.get(vid)
  if (pending) return pending
  if (!resolver) throw new Error('当前 VBox 缺少加密原语或网络能力')
  const promise = resolver
    .resolve({ vid, codec_mode: 'default', content_type: '1004' })
    .then((result) => {
      optionPending.delete(vid)
      if (!('options' in result)) {
        const failure = new Error(friendlyError(result.error_code)) as Error & { code?: string }
        failure.code = result.error_code
        throw failure
      }
      if (!result.options.length) {
        const failure = new Error(friendlyError('VIDEO_MODEL_LIST_EMPTY')) as Error & { code?: string }
        failure.code = 'VIDEO_MODEL_LIST_EMPTY'
        throw failure
      }
      optionCache.set(vid, result.options)
      return result.options
    })
    .catch((error) => {
      optionPending.delete(vid)
      throw error
    })
  optionPending.set(vid, promise)
  return promise
}

function chooseOption(options: PlaybackOption[], preferredQuality: string): PlaybackOption {
  const preferred = preferredQuality
    ? options.find((option) => option.Quality === preferredQuality)
    : undefined
  if (preferred) return preferred
  const sorted = options.slice().sort((a, b) => {
    const aH264 = /^(h264|avc1?)$/i.test(a.Codec) ? 1 : 0
    const bH264 = /^(h264|avc1?)$/i.test(b.Codec) ? 1 : 0
    if (aH264 !== bH264) return bH264 - aH264
    return (b.Height || 0) - (a.Height || 0)
  })
  return sorted[0] || options[0]
}

/* ---------------- auth / reactions ---------------- */

const loggedIn = ref(false)
const favoriteIds = ref<Set<string>>(new Set())
const likedIds = ref<Set<string>>(new Set())
const favoriteBusy = ref(false)
const likeBusy = ref(false)

const currentFavorited = computed(() => !!currentCard.value && favoriteIds.value.has(currentCard.value.id))
const currentLiked = computed(() => !!currentCard.value && likedIds.value.has(currentCard.value.id))

async function refreshAuth(): Promise<void> {
  const host = vbox
  if (!host || !caps.auth) {
    loggedIn.value = false
    return
  }
  try {
    const status = await host.auth.status()
    loggedIn.value = !!status?.loggedIn
  } catch {
    loggedIn.value = false
  }
  if (!loggedIn.value || !http || !caps.crypto) {
    favoriteIds.value = new Set()
    likedIds.value = new Set()
    return
  }
  const now = Date.now()
  const [fav, likes] = await Promise.allSettled([loadFavoriteIds(http, now), loadLikes(http, 0, 50, now)])
  if (fav.status === 'fulfilled') favoriteIds.value = fav.value
  if (likes.status === 'fulfilled') likedIds.value = new Set(likes.value.items.map((item) => item.id))
}

function requireLogin(): boolean {
  if (loggedIn.value) return true
  toast('登录后才能使用该功能', 'warning')
  goMine()
  return false
}

async function toggleFavorite(): Promise<void> {
  const id = currentCard.value?.id
  if (!id || !http || !caps.crypto || favoriteBusy.value) return
  if (!requireLogin()) return
  favoriteBusy.value = true
  try {
    const next = !favoriteIds.value.has(id)
    await setFavorite(http, id, next, Date.now())
    if (disposed) return
    const set = new Set(favoriteIds.value)
    if (next) set.add(id)
    else set.delete(id)
    favoriteIds.value = set
    toast(next ? '已收藏' : '已取消收藏', 'success')
  } catch (error) {
    if (!disposed) {
      toast(
        `收藏操作失败：${
          isAuthExpiredError(error) ? '登录状态已失效，请重新登录' : friendlyServiceError(error, '请稍后重试')
        }`,
        'error',
      )
    }
  } finally {
    if (!disposed) favoriteBusy.value = false
  }
}

async function toggleLike(): Promise<void> {
  const id = currentCard.value?.id
  if (!id || !http || !caps.crypto || likeBusy.value) return
  if (!requireLogin()) return
  likeBusy.value = true
  try {
    const next = !likedIds.value.has(id)
    await setSeriesLike(
      http,
      { seriesId: id, videoId: currentEpisode.value?.vid || undefined, liked: next },
      Date.now(),
    )
    if (disposed) return
    const set = new Set(likedIds.value)
    if (next) set.add(id)
    else set.delete(id)
    likedIds.value = set
    toast(next ? '已点赞' : '已取消点赞', 'success')
  } catch (error) {
    if (!disposed) {
      toast(
        `点赞操作失败：${
          isAuthExpiredError(error) ? '登录状态已失效，请重新登录' : friendlyServiceError(error, '请稍后重试')
        }`,
        'error',
      )
    }
  } finally {
    if (!disposed) likeBusy.value = false
  }
}

/* ---------------- feed loading ---------------- */

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break the feed.
  }
}

function friendlyFeedError(error: unknown): string {
  const record = (error || {}) as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED') {
    return '网络请求被拒绝，请检查插件的 net 权限与 net 白名单'
  }
  if (code === 'E_TIMEOUT') return '请求超时，请稍后重试'
  if (code === 'E_NETWORK') return '网络请求失败，请检查网络后重试'
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  return message || '加载推荐失败，请稍后重试'
}

function shuffle<T>(list: T[]): T[] {
  const out = list.slice()
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function placeholderCard(seriesId: string): FeedCard {
  return {
    id: seriesId,
    title: '',
    cover: '',
    description: '',
    episodeCount: 0,
    badge: '',
    tags: [],
    firstEpisodeVid: '',
    recommendInfo: '',
    contentType: 1004,
    showType: 0,
    groupId: '',
    filterInfo: '',
  }
}

function mergeUnique(base: FeedCard[], incoming: FeedCard[]): FeedCard[] {
  const seen = new Set(base.map((item) => item.id))
  const out = base.slice()
  for (const item of incoming) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

async function fetchFirst(tab: FeedTab): Promise<void> {
  const client = http
  if (!client || !caps.crypto) return
  const state = tabStates[tab]
  if (state.loading) return
  const token = ++state.token
  state.loading = true
  state.loadingMore = false
  state.loaded = false
  state.error = ''
  state.moreError = ''
  state.hasMore = true
  state.pages = 0
  state.request = null
  try {
    const result = await loadFeedEntry(client, tab, undefined, Date.now())
    if (disposed || token !== state.token) return
    if (tab === '16') {
      const existing = tabStates['16'].items
      if (existing.length) {
        state.items = mergeUnique(existing, shuffle(result.page.items))
      } else {
        state.items = shuffle(result.page.items)
      }
      recommendIndex.value = 0
    } else {
      state.items = mergeUnique(state.items, result.page.items)
    }
    state.request = result.state
    state.hasMore = result.page.hasMore
    state.pages = 1
    state.loaded = true
  } catch (error) {
    if (disposed || token !== state.token) return
    state.error = friendlyFeedError(error)
    state.loaded = true
  } finally {
    if (!disposed && token === state.token) state.loading = false
  }
}

async function loadMore(tab: FeedTab, retry = false): Promise<void> {
  const client = http
  const state = tabStates[tab]
  if (
    !client ||
    !caps.crypto ||
    state.loading ||
    state.loadingMore ||
    !state.loaded ||
    !state.request ||
    !state.hasMore ||
    state.pages >= MAX_FEED_PAGES ||
    (state.moreError && !retry)
  ) {
    return
  }
  const token = state.token
  state.loadingMore = true
  state.moreError = ''
  try {
    const result = await loadFeedMore(client, tab, state.request, Date.now())
    if (disposed || token !== state.token) return
    const incoming = tab === '16' ? shuffle(result.page.items) : result.page.items
    const before = new Set(state.items.map((item) => item.id))
    state.items = mergeUnique(state.items, incoming)
    if (tab !== '16' && activeTab.value === tab && categoryPlaying.value) {
      const added = incoming.filter((item) => !before.has(item.id))
      if (added.length) categoryQueue.value = mergeUnique(categoryQueue.value, added)
    }
    state.request = result.state
    state.pages += 1
    state.hasMore = result.page.hasMore && result.page.items.length > 0 && state.pages < MAX_FEED_PAGES
    if (result.page.items.length === 0) state.hasMore = false
  } catch (error) {
    if (!disposed && token === state.token) state.moreError = friendlyFeedError(error)
  } finally {
    if (!disposed && token === state.token) state.loadingMore = false
  }
}

function ensureTabLoaded(tab: FeedTab): void {
  const state = tabStates[tab]
  if (!http || !caps.crypto || state.loaded || state.loading || state.error) return
  void fetchFirst(tab)
}

function retryTab(tab: FeedTab): void {
  const state = tabStates[tab]
  state.error = ''
  state.loading = false
  state.token += 1
  void fetchFirst(tab)
}

/* ---------------- navigation / tabs / covers ---------------- */

function goSearch(): void {
  if (typeof location !== 'undefined') location.hash = '#/search'
}

function goMine(): void {
  if (typeof location !== 'undefined') location.hash = '#/mine'
}

function selectTab(tab: FeedTab): void {
  if (tab === activeTab.value) {
    if (tab !== '16' && categoryPlaying.value) {
      categoryPlaying.value = false
    }
    return
  }
  activeTab.value = tab
  categoryPlaying.value = false
  ensureTabLoaded(tab)
  if (tab !== '16') {
    void nextTick(() => {
      if (coverScroll.value) coverScroll.value.scrollTop = 0
    })
  }
}

const coverScroll = ref<HTMLElement | null>(null)
let coverScrollTimer: ReturnType<typeof setTimeout> | null = null
function onCoverScroll(): void {
  if (coverScrollTimer) clearTimeout(coverScrollTimer)
  coverScrollTimer = setTimeout(() => {
    coverScrollTimer = null
    const el = coverScroll.value
    if (!el || activeTab.value === '16') return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) void loadMore(activeTab.value)
  }, 140)
}

function playFromCover(item: FeedCard): void {
  const tab = activeTab.value
  if (tab === '16') return
  const state = tabStates[tab]
  const hit = state.items.find((entry) => entry.id === item.id)
  const clicked = hit || item
  const rest = state.items.filter((entry) => entry.id !== clicked.id)
  categoryQueue.value = [clicked, ...rest]
  categoryIndex.value = 0
  categoryPlaying.value = true
}

function applyDetailToCard(card: FeedCard, detail: VideoDetail): void {
  const series = detail.series
  if (series.title) card.title = series.title
  if (series.cover) card.cover = series.cover
  if (series.description) card.description = series.description
  if (series.episodeCount) card.episodeCount = series.episodeCount
  if (series.badge) card.badge = series.badge
  if (series.tags?.length) card.tags = series.tags
  const firstVid = detail.episodes[0]?.vid
  if (firstVid) card.firstEpisodeVid = firstVid
  if (!card.episodeCount) card.episodeCount = detail.episodes.length
}

/* ---------------- playback state ---------------- */

const handleReady = ref(false)
let rawHandle: VBoxPlaybackHandle | null = null
let handleOffs: Array<() => void> = []
let playToken = 0

const currentDetail = ref<VideoDetail | null>(null)
const currentEpisodeIndex = ref(-1)
const episodes = computed<Episode[]>(() => currentDetail.value?.episodes || [])
const currentEpisode = computed<Episode | null>(
  () => episodes.value[currentEpisodeIndex.value] || null,
)
const currentOptions = ref<PlaybackOption[]>([])
const currentOption = ref<PlaybackOption | null>(null)
const detailLoading = ref(false)
const episodeLoading = ref(false)
const playState = ref<VBoxPlaybackState>('idle')
const playError = ref('')
const currentTime = ref(0)
const duration = ref(0)
const progressPercent = ref(0)
const seekPreview = ref<number | null>(null)
const muted = ref(false)
const volume = ref(100)
const preferredQuality = ref('')
const autoNext = ref(true)
const displayTime = computed(() => (seekPreview.value != null ? seekPreview.value : currentTime.value))
const currentSeriesTitle = computed(() => currentDetail.value?.series.title || currentCard.value?.title || '红果短剧')
const currentDescription = computed(
  () => currentDetail.value?.series.description || currentCard.value?.description || '',
)
const currentTags = computed(() => {
  const tags = currentDetail.value?.series.tags || currentCard.value?.tags || []
  return tags.slice(0, 4)
})
const currentBadge = computed(() => currentDetail.value?.series.badge || currentCard.value?.badge || '')
const episodeCount = computed(
  () => episodes.value.length || currentDetail.value?.series.episodeCount || currentCard.value?.episodeCount || 0,
)
const episodeSubLabel = computed(() =>
  episodeCount.value > 0 ? `第${Math.max(1, currentEpisodeValueNumber())}集 / 共${episodeCount.value}集` : '选集',
)

function currentEpisodeValueNumber(): number {
  const ep = currentEpisode.value
  if (!ep) return 1
  return ep.index > 0 ? ep.index : Math.max(1, currentEpisodeIndex.value + 1)
}

const playStateLabel = computed(() => {
  if (detailLoading.value) return '加载中'
  if (episodeLoading.value) return '解析中'
  if (playState.value === 'playing') return '播放中'
  if (playState.value === 'paused') return '已暂停'
  if (playState.value === 'opening') return '正在打开'
  if (playState.value === 'ended') return '已播完'
  if (playState.value === 'error') return '播放出错'
  return '待播放'
})

function errorMessage(error: unknown, fallback: string): string {
  const record = error as { code?: unknown; message?: unknown } | null
  const code = typeof record?.code === 'string' ? record.code : ''
  if (code && /^[A-Z][A-Z0-9_]+$/.test(code) && code !== 'APP_BUSINESS_ERROR') {
    const friendly = friendlyError(code)
    if (!friendly.startsWith('解析失败')) return friendly
  }
  return friendlyServiceError(error, fallback)
}

/* ---------------- danmaku ---------------- */

const danmakuItems = ref<DanmakuItem[]>([])
const danmakuLoading = ref(false)
const danmakuEnded = ref(true)
let danmakuEpoch = 0
let danmakuNextStart = 0
let danmakuCursor = ''
let danmakuDurationMs = 0
let danmakuEpisodeId = ''

function resetDanmaku(): void {
  danmakuEpoch += 1
  danmakuItems.value = []
  danmakuLoading.value = false
  danmakuEnded.value = true
  danmakuNextStart = 0
  danmakuCursor = ''
  danmakuDurationMs = 0
  danmakuEpisodeId = ''
}

async function loadDanmakuPage(
  epVid: string,
  durationMs: number,
  startMs: number,
  cursor: string,
  reset: boolean,
): Promise<void> {
  const client = http
  const seriesId = currentDetail.value?.series.id
  if (!client || !caps.crypto || !seriesId) return
  if (danmakuLoading.value && !reset) return
  const epoch = reset ? ++danmakuEpoch : danmakuEpoch
  danmakuLoading.value = true
  try {
    const page = await loadDanmakuWindow(
      client,
      seriesId,
      epVid,
      durationMs,
      startMs,
      cursor,
      Date.now(),
    )
    if (disposed || epoch !== danmakuEpoch) return
    if (reset) {
      danmakuItems.value = page.items
    } else {
      const seen = new Set(danmakuItems.value.map((item) => item.id || `${item.offsetMs}:${item.text}`))
      const merged = danmakuItems.value.slice()
      for (const item of page.items) {
        const key = item.id || `${item.offsetMs}:${item.text}`
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(item)
      }
      danmakuItems.value = merged
    }
    danmakuNextStart = page.nextStartMs
    danmakuCursor = page.cursor
    danmakuEnded.value = !page.hasMore || page.nextStartMs <= startMs
  } catch {
    if (disposed || epoch !== danmakuEpoch) return
    danmakuEnded.value = true
  } finally {
    if (!disposed && epoch === danmakuEpoch) danmakuLoading.value = false
  }
}

function startDanmakuFor(ep: Episode, durationSec: number): void {
  resetDanmaku()
  if (!http || !caps.crypto || !currentDetail.value) return
  const seconds = ep.duration > 0 ? ep.duration : Number(durationSec) || 0
  danmakuDurationMs = Math.max(0, Math.floor(seconds * 1000))
  danmakuEpisodeId = ep.vid
  if (!danmakuDurationMs) return
  void loadDanmakuPage(ep.vid, danmakuDurationMs, 0, '', true)
}

function maybeLoadNextDanmaku(): void {
  const ep = currentEpisode.value
  if (!ep || danmakuEnded.value || danmakuLoading.value) return
  if (danmakuEpisodeId !== ep.vid) return
  if (currentTime.value * 1000 + 5000 < danmakuNextStart) return
  void loadDanmakuPage(danmakuEpisodeId, danmakuDurationMs, danmakuNextStart, danmakuCursor, false)
}

const activeDanmaku = computed(() => {
  const nowMs = Math.floor(currentTime.value * 1000)
  const out: Array<{ key: string; text: string; style: Record<string, string> }> = []
  for (const item of danmakuItems.value) {
    const elapsed = nowMs - item.offsetMs
    if (elapsed < 0 || elapsed > 8000) continue
    const top = 12 + ((out.length * 13) % 62)
    const left = 100 - (elapsed / 8000) * 118
    out.push({
      key: item.id || `${item.offsetMs}:${item.text}`,
      text: item.text,
      style: { top: `${top}%`, left: `${Math.max(-10, left)}%` },
    })
    if (out.length >= 24) break
  }
  return out
})

function onDanmakuSent(payload: { text: string; offsetMs: number }): void {
  const item: DanmakuItem = {
    id: `local-${Date.now()}`,
    offsetMs: Math.max(0, Math.floor(payload.offsetMs)),
    text: payload.text,
    diggCount: 0,
  }
  danmakuItems.value = [...danmakuItems.value, item]
}

/* ---------------- comments / filters panels ---------------- */

const commentsOpen = ref(false)
const filterOpen = ref(false)
const episodeSheetOpen = ref(false)
const qualityOpen = ref(false)
const filterIds = ref<string[]>([])
const metaHovered = ref(false)

function openComments(): void {
  commentsOpen.value = true
}

function needLoginFromDrawer(): void {
  toast('请先在“我的”完成登录', 'warning')
  goMine()
}

async function applyFilters(): Promise<void> {
  const filters = vbox?.filters
  if (!filters) return
  try {
    if (filterIds.value.length) await filters.apply([...filterIds.value])
    else await filters.clear()
  } catch (error) {
    toast(`滤镜应用失败：${friendlyServiceError(error, '宿主暂不支持该滤镜')}`, 'warning')
  }
}

function toggleFilter(id: string): void {
  const set = new Set(filterIds.value)
  if (set.has(id)) set.delete(id)
  else set.add(id)
  filterIds.value = Array.from(set)
  void applyFilters()
}

function clearFilters(): void {
  filterIds.value = []
  void applyFilters()
}

async function clearHostFilters(): Promise<void> {
  try {
    await vbox?.filters?.clear?.()
  } catch {
    // Best-effort cleanup.
  }
}

const controlsVisible = computed(
  () =>
    metaHovered.value ||
    playState.value === 'paused' ||
    playState.value === 'error' ||
    episodeSheetOpen.value ||
    filterOpen.value ||
    commentsOpen.value ||
    qualityOpen.value,
)

/* ---------------- playback lifecycle ---------------- */

function persistCurrent(): void {
  const detail = currentDetail.value
  const ep = currentEpisode.value
  if (!detail || !ep) return
  const time = currentTime.value
  const total = duration.value || currentOption.value?.Duration || ep.duration || 0
  if (time <= 0) return
  persistWatchRecord(http, detail, currentEpisodeIndex.value, ep.vid, time, total, loggedIn.value)
}

let lastSaveAt = 0
function maybePersistProgress(): void {
  if (!currentDetail.value || !currentEpisode.value) return
  const now = Date.now()
  if (now - lastSaveAt < 8000) return
  lastSaveAt = now
  persistCurrent()
}

async function stopHandleOnly(): Promise<void> {
  const handle = rawHandle
  rawHandle = null
  handleReady.value = false
  const offs = handleOffs
  handleOffs = []
  for (const off of offs) {
    try {
      off()
    } catch {
      // Listener already detached.
    }
  }
  if (handle) {
    try {
      await handle.stop()
    } catch {
      // Handle already stopped.
    }
  }
}

async function stopPlayback(clear = true): Promise<void> {
  if (currentDetail.value && currentEpisode.value) persistCurrent()
  if (metaLeaveTimer) clearTimeout(metaLeaveTimer)
  metaLeaveTimer = null
  await stopHandleOnly()
  if (clear) {
    currentDetail.value = null
    currentEpisodeIndex.value = -1
    currentOptions.value = []
    currentOption.value = null
    detailLoading.value = false
    episodeLoading.value = false
    playState.value = 'idle'
    playError.value = ''
    currentTime.value = 0
    duration.value = 0
    progressPercent.value = 0
    seekPreview.value = null
    resetDanmaku()
  }
}

async function startEpisode(epIndex: number, startSec: number, token: number): Promise<void> {
  if (token !== playToken) return
  const detail = currentDetail.value
  const ep = detail?.episodes[epIndex]
  if (!detail || !ep) {
    playState.value = 'error'
    playError.value = '该短剧暂无可播放的分集'
    detailLoading.value = false
    episodeLoading.value = false
    return
  }
  currentEpisodeIndex.value = epIndex
  detailLoading.value = false
  episodeLoading.value = true
  playError.value = ''
  playState.value = 'opening'
  currentTime.value = startSec > 0 ? startSec : 0
  duration.value = ep.duration || 0
  progressPercent.value = 0
  seekPreview.value = null
  try {
    const options = await getOptions(ep.vid)
    if (token !== playToken) return
    currentOptions.value = options
    const option = chooseOption(options, preferredQuality.value)
    await startPlayback(option, ep, epIndex, startSec, token)
  } catch (error) {
    if (token !== playToken) return
    playState.value = 'error'
    playError.value = errorMessage(error, '播放解析失败，请稍后重试')
  } finally {
    if (token === playToken) episodeLoading.value = false
  }
}

function attachHandleEvents(handle: VBoxPlaybackHandle, option: PlaybackOption, token: number): void {
  let endedOnce = false
  const offs: Array<() => void> = []
  offs.push(
    handle.on('state', (state) => {
      if (token !== playToken || rawHandle !== handle) return
      playState.value = state
      if (state === 'paused') persistCurrent()
      if (state === 'playing' && playError.value) playError.value = ''
    }),
  )
  offs.push(
    handle.on('progress', (progress) => {
      if (token !== playToken || rawHandle !== handle) return
      currentTime.value = Math.max(0, Number(progress.time) || 0)
      if (progress.duration && progress.duration > 0) duration.value = progress.duration
      else if (!duration.value && option.Duration > 0) duration.value = option.Duration
      const total = duration.value || option.Duration || 0
      progressPercent.value =
        typeof progress.percent === 'number'
          ? Math.max(0, Math.min(100, progress.percent))
          : total > 0
            ? Math.max(0, Math.min(100, (currentTime.value / total) * 100))
            : 0
      maybePersistProgress()
      maybeLoadNextDanmaku()
    }),
  )
  offs.push(
    handle.on('ended', () => {
      if (token !== playToken || rawHandle !== handle || endedOnce) return
      endedOnce = true
      playState.value = 'ended'
      progressPercent.value = 100
      persistCurrent()
      if (autoNext.value && currentEpisodeIndex.value < episodes.value.length - 1) {
        void switchEpisode(currentEpisodeIndex.value + 1, 0)
      } else if (currentEpisodeIndex.value >= episodes.value.length - 1) {
        toast('最后一集已播完，上下滑动切换短剧', 'info')
      }
    }),
  )
  offs.push(
    handle.on('error', (failure) => {
      if (token !== playToken || rawHandle !== handle) return
      playState.value = 'error'
      playError.value = failure?.message || '播放器播放失败，请稍后重试'
    }),
  )
  handleOffs = offs
}

async function startPlayback(
  option: PlaybackOption,
  ep: Episode,
  epIndex: number,
  startSec: number,
  token: number,
): Promise<void> {
  const host = vbox
  const card = currentCard.value
  const detail = currentDetail.value
  if (!host || !card || !detail) return
  if (!caps.player) {
    throw new Error('当前 VBox 不支持播放器能力')
  }
  await nextTick()
  if (token !== playToken) return
  await stopHandleOnly()
  if (token !== playToken) return
  const screen = screenEls.get(card.id) || null
  const useEmbed = caps.embed && !!screen
  const source: VBoxPlaySource = {
    url: option.URL,
    title: `${detail.series.title || '红果短剧'} · 第${ep.index > 0 ? ep.index : epIndex + 1}集`,
  }
  if (option.Key) source.decryptKey = option.Key
  if (startSec > 0) source.startSec = startSec
  const options: VBoxPlayOptions = {
    muted: muted.value,
    volume: volume.value,
    fit: 'contain',
  }
  if (useEmbed && screen) options.element = screen
  let handle: VBoxPlaybackHandle
  try {
    handle = await host.player.play(source, options)
  } catch (error) {
    if (token === playToken) {
      playState.value = 'error'
      playError.value = friendlyServiceError(error, '启动播放失败，请稍后重试')
    }
    return
  }
  if (token !== playToken || !feedVisible.value) {
    try {
      await handle.stop()
    } catch {
      // Stale handle already stopped.
    }
    return
  }
  rawHandle = handle
  handleReady.value = true
  currentOption.value = option
  playState.value = handle.state || 'opening'
  currentTime.value = startSec > 0 ? startSec : 0
  duration.value = option.Duration || ep.duration || 0
  progressPercent.value =
    duration.value > 0 ? Math.max(0, Math.min(100, (currentTime.value / duration.value) * 100)) : 0
  lastSaveAt = Date.now()
  attachHandleEvents(handle, option, token)
  if (filterIds.value.length) void applyFilters()
  startDanmakuFor(ep, option.Duration || ep.duration || 0)
}

async function activateSlide(cardId: string): Promise<void> {
  const card = currentCard.value
  if (!card || card.id !== cardId || !feedVisible.value) return
  const token = ++playToken
  await stopHandleOnly()
  if (token !== playToken) return
  detailLoading.value = true
  episodeLoading.value = false
  playError.value = ''
  playState.value = 'opening'
  currentDetail.value = null
  currentEpisodeIndex.value = -1
  currentOptions.value = []
  currentOption.value = null
  currentTime.value = 0
  duration.value = 0
  progressPercent.value = 0
  seekPreview.value = null
  resetDanmaku()
  try {
    if (!http || !caps.crypto || !resolver) {
      throw new Error('当前 VBox 缺少网络或加密原语能力（net / crypto），无法解析播放地址')
    }
    const detail = await getDetail(card.id)
    if (disposed || token !== playToken || !feedVisible.value) return
    applyDetailToCard(card, detail)
    currentDetail.value = detail
    let epIndex = 0
    let startSec = 0
    const direct = pendingDirect && pendingDirect.id === card.id ? pendingDirect : null
    if (direct) {
      pendingDirect = null
      if (direct.vid) {
        const found = detail.episodes.findIndex((episode) => episode.vid === direct.vid)
        if (found >= 0) epIndex = found
      }
      startSec = Math.max(0, direct.startSec)
    } else {
      const point = await resolveResumePoint(http, card.id, loggedIn.value)
      if (disposed || token !== playToken) return
      const picked = pickResumeEpisode(detail, point)
      epIndex = picked.index
      startSec = picked.startSec
    }
    await startEpisode(epIndex, startSec, token)
  } catch (error) {
    if (disposed || token !== playToken) return
    detailLoading.value = false
    episodeLoading.value = false
    playState.value = 'error'
    playError.value = errorMessage(error, '加载短剧播放地址失败，请稍后重试')
  }
}

async function retryCurrent(): Promise<void> {
  const card = currentCard.value
  if (!card || !feedVisible.value) return
  detailCache.delete(card.id)
  detailPending.delete(card.id)
  for (const ep of currentDetail.value?.episodes || []) optionCache.delete(ep.vid)
  await activateSlide(card.id)
}

async function switchEpisode(index: number, startSec = 0): Promise<void> {
  const detail = currentDetail.value
  if (!detail || index < 0 || index >= detail.episodes.length) return
  episodeSheetOpen.value = false
  qualityOpen.value = false
  filterOpen.value = false
  if (index === currentEpisodeIndex.value && rawHandle && startSec === 0) return
  if (currentEpisode.value) persistCurrent()
  const token = ++playToken
  await stopHandleOnly()
  if (token !== playToken) return
  await startEpisode(index, startSec, token)
}

function playPrevEpisode(): void {
  if (currentEpisodeIndex.value > 0) void switchEpisode(currentEpisodeIndex.value - 1)
  else toast('已经是第一集', 'info')
}

function playNextEpisode(): void {
  if (currentEpisodeIndex.value >= 0 && currentEpisodeIndex.value < episodes.value.length - 1) {
    void switchEpisode(currentEpisodeIndex.value + 1)
  } else toast('已经是最后一集', 'info')
}

async function togglePlayback(): Promise<void> {
  if (!rawHandle) {
    if (currentDetail.value?.episodes.length) {
      const token = ++playToken
      await startEpisode(Math.max(0, currentEpisodeIndex.value), 0, token)
    }
    return
  }
  try {
    if (rawHandle.state === 'paused') await rawHandle.play()
    else if (rawHandle.state === 'playing') await rawHandle.pause()
    else await rawHandle.play()
  } catch (error) {
    toast(`播放控制失败：${friendlyServiceError(error, '请稍后重试')}`, 'error')
  }
}

async function changeQuality(option: PlaybackOption): Promise<void> {
  const ep = currentEpisode.value
  if (!ep) return
  qualityOpen.value = false
  if (currentOption.value?.URL === option.URL) return
  preferredQuality.value = option.Quality || ''
  const time = currentTime.value
  persistCurrent()
  const token = ++playToken
  await stopHandleOnly()
  if (token !== playToken) return
  currentOption.value = option
  await startPlayback(option, ep, currentEpisodeIndex.value, time, token)
}

function onSeekInput(event: Event): void {
  const target = event.target as HTMLInputElement
  const value = Number(target.value)
  if (Number.isFinite(value)) seekPreview.value = Math.max(0, Math.min(duration.value || value, value))
}

async function onSeekChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement
  const value = Number(seekPreview.value ?? target.value)
  seekPreview.value = null
  if (!Number.isFinite(value) || !rawHandle) return
  const clamped = Math.max(0, Math.min(duration.value || value, value))
  try {
    await rawHandle.seek(clamped)
    currentTime.value = clamped
  } catch (error) {
    toast(`跳转失败：${friendlyServiceError(error, '请稍后重试')}`, 'warning')
  }
}

function onVolumeInput(event: Event): void {
  const target = event.target as HTMLInputElement
  const value = Math.max(0, Math.min(100, Number(target.value) || 0))
  volume.value = value
  if (muted.value && value > 0) {
    muted.value = false
    void rawHandle?.setMuted(false).catch(() => undefined)
  }
  void rawHandle?.setVolume(value).catch(() => undefined)
}

function toggleMute(): void {
  muted.value = !muted.value
  void rawHandle?.setMuted(muted.value).catch(() => undefined)
}

function selectEpisode(index: number): void {
  void switchEpisode(index)
}

/* ---------------- vertical swipe feed ---------------- */

const feedViewport = ref<HTMLElement | null>(null)
const screenEls = new Map<string, HTMLElement>()
let scrollTimer: ReturnType<typeof setTimeout> | null = null
let wheelLockUntil = 0
let dragging = false
let dragStartY = 0
let dragStartScroll = 0
let dragPointerId = -1
let metaLeaveTimer: ReturnType<typeof setTimeout> | null = null

function registerScreen(el: unknown, id: string): void {
  if (el instanceof HTMLElement) screenEls.set(id, el)
  else screenEls.delete(id)
}

function scrollToSlide(index: number, smooth = false): void {
  const viewport = feedViewport.value
  if (!viewport) return
  const clamped = Math.max(0, Math.min(displayQueue.value.length - 1, index))
  viewport.scrollTo({
    top: clamped * viewport.clientHeight,
    behavior: smooth ? 'smooth' : 'auto',
  })
}

function setSlideIndex(index: number): void {
  const clamped = Math.max(0, Math.min(Math.max(0, displayQueue.value.length - 1), index))
  if (activeTab.value === '16') recommendIndex.value = clamped
  else categoryIndex.value = clamped
}

function goToSlide(index: number): void {
  const queue = displayQueue.value
  if (!queue.length) return
  const target = Math.max(0, Math.min(queue.length - 1, index))
  wheelLockUntil = Date.now() + 460
  if (target >= queue.length - 2) void loadMore(activeTab.value)
  scrollToSlide(target, true)
}

function onFeedScroll(): void {
  if (scrollTimer) clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => {
    scrollTimer = null
    if (disposed || dragging || !feedVisible.value) return
    const viewport = feedViewport.value
    if (!viewport) return
    const index = Math.round(viewport.scrollTop / Math.max(1, viewport.clientHeight))
    const clamped = Math.max(0, Math.min(displayQueue.value.length - 1, index))
    if (clamped !== displayIndex.value) setSlideIndex(clamped)
    if (clamped >= displayQueue.value.length - 2) void loadMore(activeTab.value)
  }, 140)
}

function onFeedWheel(event: WheelEvent): void {
  if (!feedVisible.value || !event.deltaY) return
  event.preventDefault()
  if (Date.now() < wheelLockUntil) return
  const queue = displayQueue.value
  if (!queue.length) return
  const direction = event.deltaY > 0 ? 1 : -1
  const target = Math.max(0, Math.min(queue.length - 1, displayIndex.value + direction))
  if (target === displayIndex.value) {
    if (direction > 0) void loadMore(activeTab.value)
    return
  }
  goToSlide(target)
}

function onFeedKeydown(event: KeyboardEvent): void {
  if (!feedVisible.value) return
  if (event.key === 'ArrowDown' || event.key === 'PageDown') {
    event.preventDefault()
    goToSlide(displayIndex.value + 1)
  } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
    event.preventDefault()
    goToSlide(displayIndex.value - 1)
  } else if (event.key === ' ') {
    event.preventDefault()
    void togglePlayback()
  }
}

function onFeedPointerDown(event: PointerEvent): void {
  if (!feedVisible.value || event.pointerType !== 'mouse' || event.button !== 0) return
  const viewport = feedViewport.value
  if (!viewport) return
  dragging = true
  dragStartY = event.clientY
  dragStartScroll = viewport.scrollTop
  dragPointerId = event.pointerId
  viewport.classList.add('is-dragging')
  try {
    viewport.setPointerCapture(event.pointerId)
  } catch {
    // Pointer capture unavailable.
  }
}

function onFeedPointerMove(event: PointerEvent): void {
  if (!dragging || event.pointerId !== dragPointerId) return
  const viewport = feedViewport.value
  if (!viewport) return
  viewport.scrollTop = dragStartScroll - (event.clientY - dragStartY)
}

function onFeedPointerUp(): void {
  if (!dragging) return
  dragging = false
  const viewport = feedViewport.value
  viewport?.classList.remove('is-dragging')
  try {
    viewport?.releasePointerCapture(dragPointerId)
  } catch {
    // No capture to release.
  }
  if (!viewport) return
  const index = Math.round(viewport.scrollTop / Math.max(1, viewport.clientHeight))
  wheelLockUntil = Date.now() + 360
  scrollToSlide(index, true)
  if (index >= displayQueue.value.length - 2) void loadMore(activeTab.value)
}

function onMetaEnter(): void {
  if (metaLeaveTimer) clearTimeout(metaLeaveTimer)
  metaLeaveTimer = null
  metaHovered.value = true
}

function onMetaLeave(): void {
  if (metaLeaveTimer) clearTimeout(metaLeaveTimer)
  metaLeaveTimer = setTimeout(() => {
    metaLeaveTimer = null
    metaHovered.value = false
  }, 280)
}

/* ---------------- watchers / lifecycle ---------------- */

watch(
  () => [feedVisible.value, activeTab.value, currentCard.value?.id || ''] as const,
  ([visible, , id]) => {
    if (!visible) {
      void stopPlayback(false)
      return
    }
    if (!id) return
    void nextTick(() => {
      const viewport = feedViewport.value
      if (viewport) {
        const targetIndex = displayIndex.value
        if (Math.abs(viewport.scrollTop - targetIndex * viewport.clientHeight) > 2) {
          scrollToSlide(targetIndex, false)
        }
        try {
          viewport.focus({ preventScroll: true })
        } catch {
          viewport.focus()
        }
      }
      void activateSlide(id)
    })
  },
)

watch(
  activeTab,
  (tab) => {
    ensureTabLoaded(tab)
  },
)

watch(
  () => props.playId,
  (nextId, oldId) => {
    if (nextId && nextId !== oldId) {
      const card = placeholderCard(nextId)
      tabStates['16'].items = mergeUnique([card], tabStates['16'].items)
      recommendIndex.value = 0
      activeTab.value = '16'
      pendingDirect = {
        id: nextId,
        vid: props.playVid || '',
        startSec: Math.max(0, Math.floor(Number(props.playStart) || 0)),
      }
    }
  },
)

let disposed = false

function onPageHide(): void {
  persistCurrent()
}

onMounted(() => {
  disposed = false
  if (props.playId) {
    pendingDirect = {
      id: props.playId,
      vid: props.playVid || '',
      startSec: Math.max(0, Math.floor(Number(props.playStart) || 0)),
    }
    const card = placeholderCard(props.playId)
    tabStates['16'].items = [card]
    recommendIndex.value = 0
    activeTab.value = '16'
  }
  ensureTabLoaded(activeTab.value)
  if (activeTab.value === '16') ensureTabLoaded('16')
  else if (http && caps.crypto) {
    // Cover tab only; recommendation feed will load lazily when switching.
  }
  void refreshAuth()
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)
})

onBeforeUnmount(() => {
  disposed = true
  playToken += 1
  persistCurrent()
  if (scrollTimer) clearTimeout(scrollTimer)
  if (coverScrollTimer) clearTimeout(coverScrollTimer)
  if (metaLeaveTimer) clearTimeout(metaLeaveTimer)
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
  void stopHandleOnly()
  resetDanmaku()
  void clearHostFilters()
})

</script>

<template>
  <section class="hg-home" :class="{ 'is-cover-view': !feedVisible }">
    <div v-if="!available" class="hg-no-host">
      <span class="hg-no-host-mark"><AppIcon name="clapperboard" :size="30" /></span>
      <h1>未检测到 VBox 宿主</h1>
      <p>请在 VBox 中通过插件管理安装并打开本插件，即可使用沉浸式短剧播放。</p>
    </div>

    <template v-else>
      <header class="hg-topbar">
        <button type="button" class="hg-top-btn hg-search-btn" aria-label="搜索短剧" @click="goSearch">
          <AppIcon name="search" :size="18" />
          <span>搜索</span>
        </button>

        <nav class="hg-tabs" aria-label="视频分类">
          <button
            v-for="tab in TABS"
            :key="tab.key"
            type="button"
            class="hg-tab"
            :class="{ 'is-active': activeTab === tab.key }"
            :aria-pressed="activeTab === tab.key"
            @click="selectTab(tab.key)"
          >
            {{ tab.label }}
          </button>
        </nav>

        <button type="button" class="hg-top-btn hg-mine-btn" aria-label="我的" @click="goMine">
          <span>我的</span>
          <AppIcon name="user" :size="18" />
        </button>
      </header>

      <!-- Category cover wall -->
      <section v-if="!feedVisible" ref="coverScroll" class="hg-cover-view" @scroll.passive="onCoverScroll">
        <div v-if="activeCoverState.loading && !activeCoverItems.length" class="hg-cover-loading">
          <div v-for="n in 8" :key="n" class="hg-cover-skeleton"></div>
        </div>
        <div v-else-if="activeCoverState.error && !activeCoverItems.length" class="hg-cover-state">
          <AppIcon name="alert" :size="28" />
          <p>{{ activeCoverState.error }}</p>
          <button type="button" class="hg-primary-btn" @click="retryTab(activeTab)">重试</button>
        </div>
        <div v-else-if="!activeCoverItems.length" class="hg-cover-state">
          <AppIcon name="film" :size="28" />
          <p>该分类暂时没有可展示的短剧</p>
        </div>
        <template v-else>
          <div class="hg-cover-grid">
            <button
              v-for="item in activeCoverItems"
              :key="item.id"
              type="button"
              class="hg-cover-card"
              :aria-label="`播放 ${item.title}`"
              @click="playFromCover(item)"
            >
              <div class="hg-cover-poster">
                <MediaCover :src="item.cover" :alt="`${item.title} 封面`" ratio="3 / 4" />
                <span v-if="item.badge" class="hg-cover-badge">{{ item.badge }}</span>
                <span class="hg-cover-play" aria-hidden="true"><AppIcon name="play" :size="18" filled /></span>
              </div>
              <strong class="hg-cover-title">{{ item.title || '短剧' }}</strong>
              <span class="hg-cover-meta">
                {{ item.episodeCount > 0 ? `共 ${item.episodeCount} 集` : '短剧' }}
                <template v-if="item.tags?.length"> · {{ item.tags[0] }}</template>
              </span>
            </button>
          </div>
          <div v-if="activeCoverState.loadingMore" class="hg-cover-more">加载更多中…</div>
          <div v-else-if="activeCoverState.moreError" class="hg-cover-more">
            <span>{{ activeCoverState.moreError }}</span>
            <button type="button" class="hg-text-btn" @click="loadMore(activeTab, true)">重试</button>
          </div>
          <div v-else-if="activeCoverState.hasMore" class="hg-cover-more">
            <button type="button" class="hg-text-btn" @click="loadMore(activeTab)">加载更多</button>
          </div>
          <p v-else class="hg-cover-end">已展示全部分类短剧</p>
        </template>
      </section>

      <!-- Immersive vertical video feed -->
      <template v-else>
        <div
          ref="feedViewport"
          class="hg-feed-viewport"
          tabindex="0"
          aria-label="上下滑动切换推荐短剧"
          @scroll.passive="onFeedScroll"
          @wheel="onFeedWheel"
          @keydown="onFeedKeydown"
          @pointerdown="onFeedPointerDown"
          @pointermove="onFeedPointerMove"
          @pointerup="onFeedPointerUp"
          @pointercancel="onFeedPointerUp"
        >
          <section
            v-for="(item, index) in displayQueue"
            :key="item.id"
            class="hg-feed-slide"
            :class="{
              'is-active': index === displayIndex,
              'is-playing': index === displayIndex && playState === 'playing',
              'is-paused': index === displayIndex && playState === 'paused',
            }"
          >
            <div
              :ref="(el) => registerScreen(el, item.id)"
              class="hg-feed-screen"
              aria-hidden="true"
            ></div>
            <div
              v-if="index !== displayIndex || (!currentOption && playState !== 'playing')"
              class="hg-feed-poster"
            >
              <MediaCover :src="item.cover" :alt="`${item.title} 封面`" fill icon="clapperboard" />
            </div>
            <div class="hg-feed-scrim" aria-hidden="true"></div>
          </section>
        </div>

        <div v-if="!displayQueue.length" class="hg-feed-state">
          <template v-if="tabStates['16'].loading">
            <AppIcon name="loader" :size="30" class="hg-spin" />
            <p>正在准备推荐短剧…</p>
          </template>
          <template v-else-if="tabStates['16'].error">
            <AppIcon name="alert" :size="30" />
            <p>{{ tabStates['16'].error }}</p>
            <div class="hg-state-actions">
              <button type="button" class="hg-primary-btn" @click="retryTab('16')">重试</button>
              <button type="button" class="hg-ghost-btn" @click="goSearch">搜索短剧</button>
            </div>
          </template>
          <template v-else>
            <AppIcon name="film" :size="30" />
            <p>暂无推荐短剧</p>
            <button type="button" class="hg-primary-btn" @click="retryTab('16')">换一批</button>
          </template>
        </div>

        <template v-if="currentCard">
          <!-- Danmaku layer -->
          <div v-if="activeDanmaku.length" class="hg-danmaku-layer" aria-hidden="true">
            <span
              v-for="item in activeDanmaku"
              :key="item.key"
              class="hg-danmaku-item"
              :style="item.style"
            >
              {{ item.text }}
            </span>
          </div>

          <!-- Right action rail -->
          <aside class="hg-action-rail" aria-label="互动操作">
            <button
              type="button"
              class="hg-rail-btn"
              :class="{ 'is-active': currentLiked }"
              :disabled="likeBusy"
              :aria-label="currentLiked ? '取消点赞' : '点赞'"
              @click="toggleLike"
            >
              <span class="hg-rail-icon"><AppIcon name="heart" :size="24" /></span>
              <span>点赞</span>
            </button>
            <button
              type="button"
              class="hg-rail-btn"
              :class="{ 'is-active': currentFavorited }"
              :disabled="favoriteBusy"
              :aria-label="currentFavorited ? '取消收藏' : '收藏'"
              @click="toggleFavorite"
            >
              <span class="hg-rail-icon"><AppIcon name="bookmark" :size="23" /></span>
              <span>收藏</span>
            </button>
            <button type="button" class="hg-rail-btn" aria-label="评论" @click="openComments">
              <span class="hg-rail-icon"><AppIcon name="message" :size="23" /></span>
              <span>评论</span>
            </button>
            <button
              type="button"
              class="hg-rail-btn"
              aria-label="切换静音"
              @click="toggleMute"
            >
              <span class="hg-rail-icon">
                <AppIcon :name="muted ? 'mute' : 'volume'" :size="22" />
              </span>
              <span>{{ muted ? '已静音' : '声音' }}</span>
            </button>
          </aside>

          <!-- Bottom-left meta + hover controls -->
          <div class="hg-meta-area" @mouseenter="onMetaEnter" @mouseleave="onMetaLeave">
            <div class="hg-meta-info">
              <span v-if="currentBadge" class="hg-badge">{{ currentBadge }}</span>
              <h1 class="hg-title">{{ currentDetail ? currentSeriesTitle : '正在加载短剧…' }}</h1>
              <p class="hg-desc">{{ currentDetail ? currentDescription : '正在获取短剧信息与分集列表' }}</p>
              <div v-if="currentTags.length" class="hg-tags">
                <span v-for="tag in currentTags" :key="tag">{{ tag }}</span>
                <span v-if="episodeCount > 0">共 {{ episodeCount }} 集</span>
              </div>
            </div>

            <div class="hg-episode-row" @click="episodeSheetOpen = true">
              <button
                type="button"
                class="hg-episode-trigger"
                :disabled="!currentDetail && !detailLoading"
                :aria-expanded="episodeSheetOpen"
                aria-label="打开选集"
              >
                <AppIcon name="list" :size="15" />
                <span>选集 · {{ currentEpisodeIndex >= 0 ? episodeSubLabel : '加载中…' }}</span>
                <AppIcon name="arrowRight" :size="13" />
              </button>
              <span class="hg-play-state">
                <i class="hg-state-dot" :class="`is-${playState}`"></i>{{ playStateLabel }}
              </span>
            </div>

            <div class="hg-controls" :class="{ 'is-open': controlsVisible }" aria-label="视频播放控件">
              <div class="hg-progress-row">
                <span class="hg-time">{{ formatDuration(displayTime) }}</span>
                <input
                  class="hg-progress-input"
                  type="range"
                  min="0"
                  :max="Math.max(1, duration || 1)"
                  step="0.1"
                  :value="seekPreview ?? currentTime"
                  :disabled="!handleReady || duration <= 0"
                  aria-label="播放进度"
                  @input="onSeekInput"
                  @change="onSeekChange"
                />
                <span class="hg-time">{{ formatDuration(duration) }}</span>
              </div>
              <div class="hg-control-row">
                <button
                  type="button"
                  class="hg-ctrl-btn"
                  :disabled="!currentDetail || currentEpisodeIndex <= 0"
                  aria-label="上一集"
                  title="上一集"
                  @click="playPrevEpisode"
                >
                  <AppIcon name="skipBack" :size="18" />
                </button>
                <button
                  type="button"
                  class="hg-ctrl-btn hg-ctrl-main"
                  :aria-label="playState === 'playing' ? '暂停' : '播放'"
                  :title="playState === 'playing' ? '暂停' : '播放'"
                  @click="togglePlayback"
                >
                  <AppIcon :name="playState === 'playing' ? 'pause' : 'play'" :size="20" :filled="playState !== 'playing'" />
                </button>
                <button
                  type="button"
                  class="hg-ctrl-btn"
                  :disabled="!currentDetail || currentEpisodeIndex >= episodes.length - 1"
                  aria-label="下一集"
                  title="下一集"
                  @click="playNextEpisode"
                >
                  <AppIcon name="skipForward" :size="18" />
                </button>
                <span class="hg-ctrl-divider"></span>
                <button
                  type="button"
                  class="hg-ctrl-btn"
                  :aria-label="muted ? '取消静音' : '静音'"
                  :title="muted ? '取消静音' : '静音'"
                  @click="toggleMute"
                >
                  <AppIcon :name="muted ? 'mute' : 'volume'" :size="18" />
                </button>
                <input
                  class="hg-volume-input"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :value="muted ? 0 : volume"
                  aria-label="音量"
                  @input="onVolumeInput"
                />
                <span class="hg-ctrl-divider"></span>
                <div class="hg-pop-anchor">
                  <button
                    type="button"
                    class="hg-ctrl-btn hg-ctrl-text"
                    :disabled="!currentOptions.length"
                    :aria-expanded="qualityOpen"
                    title="清晰度"
                    @click="qualityOpen = !qualityOpen; filterOpen = false; episodeSheetOpen = false"
                  >
                    <AppIcon name="sparkles" :size="16" />
                    <span>{{ currentOption?.Quality || '清晰度' }}</span>
                  </button>
                  <div v-if="qualityOpen" class="hg-quality-menu" role="menu">
                    <button
                      v-for="option in currentOptions"
                      :key="option.URL"
                      type="button"
                      class="hg-quality-item"
                      :class="{ 'is-active': currentOption?.URL === option.URL }"
                      role="menuitem"
                      @click="changeQuality(option)"
                    >
                      <span>{{ option.Quality || `${option.Height}P` }}</span>
                      <small>{{ option.Width }}×{{ option.Height }} · {{ option.Codec }}</small>
                      <AppIcon v-if="currentOption?.URL === option.URL" name="check" :size="14" />
                    </button>
                  </div>
                </div>
                <div class="hg-pop-anchor">
                  <button
                    type="button"
                    class="hg-ctrl-btn hg-ctrl-text"
                    :class="{ 'is-active': filterIds.length > 0 || filterOpen }"
                    :aria-expanded="filterOpen"
                    title="视频滤镜"
                    @click="filterOpen = !filterOpen; qualityOpen = false; episodeSheetOpen = false"
                  >
                    <AppIcon name="filter" :size="16" />
                    <span>滤镜{{ filterIds.length ? `(${filterIds.length})` : '' }}</span>
                  </button>
                </div>
                <span class="hg-ctrl-spacer"></span>
                <button
                  type="button"
                  class="hg-ctrl-btn hg-ctrl-text"
                  :class="{ 'is-active': autoNext }"
                  :aria-pressed="autoNext"
                  title="自动连播"
                  @click="autoNext = !autoNext"
                >
                  <span>连播{{ autoNext ? '开' : '关' }}</span>
                </button>
              </div>
            </div>
          </div>

          <div
            v-if="playState === 'opening' || episodeLoading || detailLoading"
            class="hg-buffering"
            role="status"
          >
            <AppIcon name="loader" :size="22" class="hg-spin" />
            <span>{{ detailLoading ? '正在加载短剧…' : episodeLoading ? '正在解析播放地址…' : '正在打开视频…' }}</span>
          </div>

          <div v-if="playError" class="hg-play-error" role="alert">
            <p>{{ playError }}</p>
            <div class="hg-state-actions">
              <button type="button" class="hg-primary-btn" @click="retryCurrent">重试</button>
              <button
                type="button"
                class="hg-ghost-btn"
                :disabled="displayIndex >= displayQueue.length - 1"
                @click="goToSlide(displayIndex + 1)"
              >
                下一部
              </button>
            </div>
          </div>

          <div class="hg-swipe-hint" aria-hidden="true">
            <AppIcon name="arrowRight" :size="13" class="hg-hint-arrow" />
            上下滑动切换短剧
          </div>
        </template>

        <div v-else-if="tabStates['16'].loading || !feedReady" class="hg-feed-state">
          <AppIcon name="loader" :size="30" class="hg-spin" />
          <p>{{ feedReady ? '正在准备推荐短剧…' : '当前 VBox 缺少网络或加密原语能力' }}</p>
        </div>
      </template>

      <EpisodeSheet
        :open="episodeSheetOpen"
        :episodes="episodes"
        :active-index="currentEpisodeIndex"
        :series-title="currentSeriesTitle"
        :episode-count="episodeCount"
        @close="episodeSheetOpen = false"
        @select="selectEpisode"
      />
      <FilterPanel
        :open="filterOpen"
        :active-ids="filterIds"
        @close="filterOpen = false"
        @toggle="toggleFilter"
        @clear="clearFilters"
      />
      <CommentDrawer
        :open="commentsOpen"
        :http="http"
        :logged-in="loggedIn"
        :series-id="currentDetail?.series.id || currentCard?.id || ''"
        :episode-id="currentEpisode?.vid || ''"
        :episode-title="currentEpisode?.title || ''"
        :episode-number="currentEpisodeValueNumber()"
        :current-time-sec="currentTime"
        :duration-ms="Math.floor((duration || currentOption?.Duration || currentEpisode?.duration || 0) * 1000)"
        @close="commentsOpen = false"
        @need-login="needLoginFromDrawer"
        @danmaku-sent="onDanmakuSent"
      />
    </template>
  </section>
</template>
