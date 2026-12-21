<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Immersive short-drama feed: full-bleed embedded playback, vertical swipe
// between recommended dramas, category cover walls, inline episode switching,
// comments/danmaku drawer and the host-rendered VBox player control bar.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import AppIcon from '../components/AppIcon.vue'
import CommentDrawer from '../components/CommentDrawer.vue'
import CoverWall from '../components/immersive/CoverWall.vue'
import FeedMetaPanel from '../components/immersive/FeedMetaPanel.vue'
import FeedTopBar from '../components/immersive/FeedTopBar.vue'
import ImmersiveActionRail from '../components/immersive/ImmersiveActionRail.vue'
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
  getLatestWatchRecord,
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
  controls:
    available &&
    supports('player.controls') &&
    !!vbox?.player?.controls &&
    typeof vbox.player.controls.mount === 'function',
  danmaku:
    available &&
    supports('danmaku') &&
    !!vbox?.danmaku &&
    typeof vbox.danmaku.mount === 'function',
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

function normalizeStoredCard(raw: unknown): FeedCard | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  if (!/^[1-9][0-9]{0,29}$/.test(id)) return null
  const str = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '')
  const num = (value: unknown, fallback: number) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  const tags = Array.isArray(row.tags)
    ? row.tags
        .filter((tag): tag is string => typeof tag === 'string')
        .slice(0, 8)
        .map((tag) => tag.slice(0, 40))
    : []
  return {
    id,
    title: str(row.title, 200),
    cover: str(row.cover, 2048),
    description: str(row.description, 4000),
    episodeCount: Math.max(0, Math.floor(num(row.episodeCount, 0))),
    badge: str(row.badge, 80),
    tags,
    firstEpisodeVid: str(row.firstEpisodeVid, 40),
    recommendInfo: str(row.recommendInfo, 4000),
    contentType: num(row.contentType, 1004),
    showType: num(row.showType, 0),
    groupId: str(row.groupId, 100),
    filterInfo: str(row.filterInfo, 500),
  }
}

function normalizeStoredFeedRequest(raw: unknown): FeedRequestState | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const flowRaw = row.flow
  const flow =
    flowRaw && typeof flowRaw === 'object'
      ? (() => {
          const item = flowRaw as Record<string, unknown>
          const flowValue = {
            cellId: typeof item.cellId === 'string' ? item.cellId.slice(0, 200) : '',
            planId: typeof item.planId === 'string' ? item.planId.slice(0, 200) : '',
            versionTag: typeof item.versionTag === 'string' ? item.versionTag.slice(0, 200) : '',
          }
          return flowValue.cellId && flowValue.planId && flowValue.versionTag ? flowValue : null
        })()
      : null
  const filterIds = Array.isArray(row.filterIds)
    ? row.filterIds
        .filter((id): id is string => typeof id === 'string' && /^[1-9][0-9]{0,29}$/.test(id))
        .slice(0, 240)
    : []
  return {
    host: typeof row.host === 'string' ? row.host : '',
    unsigned: Boolean(row.unsigned),
    flow,
    filterIds,
    offset: Math.max(0, Math.floor(Number(row.offset) || 0)),
    sessionId: typeof row.sessionId === 'string' ? row.sessionId.slice(0, 200) : '',
    sessionUuid: typeof row.sessionUuid === 'string' ? row.sessionUuid.slice(0, 200) : '',
    pageCount: Math.max(0, Math.floor(Number(row.pageCount) || 0)),
  }
}

async function restoreFeedState(): Promise<boolean> {
  const storage = vbox?.storage
  if (!storage || typeof storage.get !== 'function') return false
  try {
    const raw = await storage.get<Record<string, unknown>>(FEED_STORAGE_KEY)
    if (!raw || typeof raw !== 'object' || raw.version !== 1) return false
    const items = Array.isArray(raw.items)
      ? raw.items.map(normalizeStoredCard).filter((item): item is FeedCard => !!item)
      : []
    if (!items.length) return false
    const state = tabStates['16']
    if (state.loaded || state.loading || state.items.length) return false
    state.items = items
    state.request = normalizeStoredFeedRequest(raw.request)
    state.hasMore = raw.hasMore !== false
    state.pages = Math.max(1, Math.min(MAX_FEED_PAGES, Math.floor(Number(raw.pages) || 1)))
    state.loaded = true
    recommendIndex.value = Math.max(0, Math.min(items.length - 1, Math.floor(Number(raw.index) || 0)))
    return true
  } catch {
    return false
  }
}

async function restoreLatestWatchedCard(): Promise<boolean> {
  const latest = await getLatestWatchRecord().catch(() => null)
  if (!latest) return false
  const state = tabStates['16']
  if (state.loaded || state.loading || state.items.length) return false
  const card: FeedCard = {
    ...placeholderCard(latest.seriesId),
    title: latest.seriesTitle,
    cover: latest.cover,
    episodeCount: latest.episodeCount,
  }
  state.items = [card]
  state.loaded = true
  recommendIndex.value = 0
  // 后台补齐推荐队列，保证之后仍可继续上下滑切换
  const client = http
  if (client && caps.crypto) {
    void loadFeedEntry(client, '16', undefined, Date.now())
      .then((result) => {
        if (disposed) return
        const extra = shuffle(result.page.items).filter((item) => item.id !== card.id)
        state.items = mergeUnique(state.items, extra)
        state.request = result.state
        state.hasMore = result.page.hasMore
        state.pages = 1
        schedulePersistFeedState()
      })
      .catch(() => {})
  }
  return true
}

function persistFeedState(): void {
  const storage = vbox?.storage
  if (!storage || typeof storage.set !== 'function') return
  const state = tabStates['16']
  try {
    // 通过 postMessage 传给宿主，必须先转成普通对象，不能直接传 Vue 响应式代理
    const payload = JSON.parse(
      JSON.stringify({
        version: 1,
        items: state.items,
        request: state.request,
        index: recommendIndex.value,
        hasMore: state.hasMore,
        pages: state.pages,
        savedAt: Date.now(),
      }),
    ) as Record<string, unknown>
    void storage.set(FEED_STORAGE_KEY, payload).catch(() => {})
  } catch {
    // 忽略存储失败，不阻塞推荐加载。
  }
}

function schedulePersistFeedState(): void {
  if (feedPersistTimer) clearTimeout(feedPersistTimer)
  feedPersistTimer = setTimeout(() => {
    feedPersistTimer = null
    if (!disposed) persistFeedState()
  }, 160)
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
    if (tab === '16') schedulePersistFeedState()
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
    if (tab === '16') schedulePersistFeedState()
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

async function refreshRecommendFeed(): Promise<void> {
  const state = tabStates['16']
  const hadPlayback = !!(currentCard.value || rawHandle || currentDetail.value)
  state.token += 1
  state.loading = false
  state.loadingMore = false
  state.loaded = false
  state.error = ''
  state.moreError = ''
  state.hasMore = true
  state.pages = 0
  state.request = null
  state.items = []
  recommendIndex.value = 0
  prefetchAttempts.clear()
  playToken += 1
  if (hadPlayback) {
    await stopPlayback(true)
  }
  if (disposed) return
  await fetchFirst('16')
}

function selectTab(tab: FeedTab): void {
  if (tab === activeTab.value) {
    if (tab === '16') {
      void refreshRecommendFeed()
    } else if (categoryPlaying.value) {
      categoryPlaying.value = false
    }
    return
  }
  activeTab.value = tab
  categoryPlaying.value = false
  ensureTabLoaded(tab)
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
const muted = ref(false)
const volume = ref(100)
const preferredQuality = ref('')
const autoNext = ref(true)
/** 剩余不足 60 秒时提前预解析下一集播放地址 */
const NEXT_PREFETCH_REMAINING_SEC = 120
const NEXT_PREFETCH_RETRY_MS = 12_000
const prefetchAttempts = new Map<string, number>()
/** 宿主控制条声明的状态（播放/进度/音量等原生命令由宿主直接执行） */
const loopEpisode = ref(false)
const danmakuEnabled = ref(true)
const danmakuOpacity = ref(0.9)
const danmakuSpeed = ref(150)
const danmakuFontSize = ref(16)
const danmakuArea = ref<'quarter' | 'half' | 'threeQuarter' | 'full'>('quarter')
const miniProgressEnabled = ref(true)

const PREFS_STORAGE_KEY = 'hongguo.prefs.v1'
const FEED_STORAGE_KEY = 'hongguo.feed.v1'
let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null
let feedPersistTimer: ReturnType<typeof setTimeout> | null = null

/** 宿主控制栏显隐由宿主实时事件同步，避免插件自己的计时器与宿主不同步 */
const controlsVisible = ref(false)

function onHostControlsVisible(event: Event): void {
  const detail = (event as CustomEvent<{ visible?: boolean }>).detail
  controlsVisible.value = Boolean(detail?.visible)
}

const videoOpening = computed(
  () => detailLoading.value || episodeLoading.value || playState.value === 'opening',
)

const introSec = ref<number | null>(null)
const outroSec = ref<number | null>(null)
let outroFired = false
let playerControls: VBoxPlayerControlsHandle | null = null
let playerControlsOff: (() => void) | null = null
let controlsMountToken = 0
let danmakuHandle: VBoxDanmakuHandle | null = null
let danmakuMountToken = 0
let lastSyncedDanmaku: DanmakuItem[] = []

function formatClock(seconds: number): string {
  const value = Math.max(0, Number(seconds) || 0)
  return value > 0.01 ? formatDuration(value) : '0:00'
}

const currentSeriesTitle = computed(() => currentDetail.value?.series.title || currentCard.value?.title || '红果短剧')
const currentDescription = computed(
  () => currentDetail.value?.series.description || currentCard.value?.description || '',
)
const currentTags = computed(() => {
  const tags = currentDetail.value?.series.tags || currentCard.value?.tags || []
  return tags.slice(0, 4)
})
function currentEpisodeValueNumber(): number {
  const ep = currentEpisode.value
  if (!ep) return 1
  return ep.index > 0 ? ep.index : Math.max(1, currentEpisodeIndex.value + 1)
}

const videoVisible = computed(
  () =>
    !!currentOption.value &&
    (playState.value === 'playing' || playState.value === 'paused'),
)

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

function onDanmakuSent(payload: { text: string; offsetMs: number }): void {
  const item: DanmakuItem = {
    id: `local-${Date.now()}`,
    offsetMs: Math.max(0, Math.floor(payload.offsetMs)),
    text: payload.text,
    diggCount: 0,
  }
  danmakuItems.value = [...danmakuItems.value, item]
}

/* ---------------- comments / host controls ---------------- */

const commentsOpen = ref(false)

const CONTROL_BUTTONS: VBoxPlayerControlButton[] = [
  'prev',
  'play',
  'next',
  'replay',
  'loop',
  'episodes',
  'danmaku',
  'mini-progress',
  'enhance',
  'quality',
  'rate',
  'volume',
  'fullscreen',
]

function openComments(): void {
  commentsOpen.value = true
}

function needLoginFromDrawer(): void {
  toast('请先在“我的”完成登录', 'warning')
  goMine()
}

function controlEpisodes(): Array<{ title: string }> {
  return episodes.value.map((ep, index) => ({
    title: ep.title || `第${ep.index > 0 ? ep.index : index + 1}集`,
  }))
}

function controlQualities(): Array<{ id: string; label: string; detail?: string }> {
  return currentOptions.value.map((option) => {
    const resolution =
      option.Width > 0 && option.Height > 0 ? `${option.Width}×${option.Height}` : ''
    const codec = option.Codec ? option.Codec.toUpperCase() : ''
    return {
      id: option.URL,
      label: option.Quality || (option.Height > 0 ? `${option.Height}P` : '默认'),
      detail: [resolution, codec].filter(Boolean).join(' · ') || undefined,
    }
  })
}

function buildControlsPatch(): VBoxPlayerControlsOptions {
  return {
    episodes: controlEpisodes(),
    activeEpisode: currentEpisodeIndex.value,
    qualities: controlQualities(),
    activeQuality: currentOption.value?.URL || '',
    loop: loopEpisode.value,
    danmaku: danmakuEnabled.value,
    danmakuSettings: true,
    danmakuOpacity: danmakuOpacity.value,
    danmakuSpeed: danmakuSpeed.value,
    danmakuFontSize: danmakuFontSize.value,
    danmakuArea: danmakuArea.value,
    miniProgress: miniProgressEnabled.value,
    introSec: introSec.value,
    outroSec: outroSec.value,
    hidden: !feedVisible.value || commentsOpen.value,
  }
}

function syncPlayerControls(): void {
  if (!playerControls) return
  void playerControls.update(buildControlsPatch()).catch(() => {})
}

function toggleLoopEpisode(): void {
  loopEpisode.value = !loopEpisode.value
  toast(loopEpisode.value ? '已开启循环播放' : '已关闭循环播放', 'info')
}

function toggleDanmaku(): void {
  danmakuEnabled.value = !danmakuEnabled.value
}

function toggleMiniProgress(): void {
  miniProgressEnabled.value = !miniProgressEnabled.value
}

function setIntroMarker(): void {
  introSec.value = Math.max(0, Math.round(currentTime.value))
  toast(`片头已设为 ${formatClock(introSec.value)}`, 'success')
}

function clearIntroMarker(): void {
  introSec.value = null
  toast('已清除片头标记', 'info')
}

function setOutroMarker(): void {
  outroSec.value = Math.max(0, Math.round(currentTime.value))
  outroFired = false
  toast(`片尾已设为 ${formatClock(outroSec.value)}`, 'success')
}

function clearOutroMarker(): void {
  outroSec.value = null
  outroFired = false
  toast('已清除片尾标记', 'info')
}

function maybeTriggerOutro(): void {
  const outro = outroSec.value
  if (outro === null || outroFired || currentTime.value < outro) return
  outroFired = true
  if (loopEpisode.value) {
    void replayCurrent()
    return
  }
  if (currentEpisodeIndex.value >= 0 && currentEpisodeIndex.value < episodes.value.length - 1) {
    void switchEpisode(currentEpisodeIndex.value + 1, 0)
  }
}

function onPlayerControlAction(action: VBoxPlayerControlsAction): void {
  switch (action.type) {
    case 'prev':
      playPrevEpisode()
      break
    case 'next':
      playNextEpisode()
      break
    case 'replay':
      void replayCurrent()
      break
    case 'select-episode':
      if (typeof action.index === 'number') selectEpisode(action.index)
      break
    case 'toggle-loop':
      toggleLoopEpisode()
      break
    case 'toggle-danmaku':
      toggleDanmaku()
      break
    case 'set-danmaku-opacity':
      if (typeof action.value === 'number') {
        danmakuOpacity.value = clampNumber(action.value, 0.1, 1)
      }
      break
    case 'set-danmaku-speed':
      if (typeof action.value === 'number') {
        danmakuSpeed.value = clampNumber(Math.round(action.value), 60, 320)
      }
      break
    case 'set-danmaku-font-size':
      if (typeof action.value === 'number') {
        danmakuFontSize.value = clampNumber(Math.round(action.value), 12, 30)
      }
      break
    case 'set-danmaku-area':
      if (
        action.area === 'quarter' ||
        action.area === 'half' ||
        action.area === 'threeQuarter' ||
        action.area === 'full'
      ) {
        danmakuArea.value = action.area
      }
      break
    case 'toggle-mini-progress':
      toggleMiniProgress()
      break
    case 'select-quality': {
      const option = currentOptions.value.find((item) => item.URL === action.qualityId)
      if (option) void changeQuality(option)
      break
    }
    case 'set-intro':
      setIntroMarker()
      break
    case 'clear-intro':
      clearIntroMarker()
      break
    case 'set-outro':
      setOutroMarker()
      break
    case 'clear-outro':
      clearOutroMarker()
      break
    case 'volume':
      if (typeof action.value === 'number') {
        volume.value = Math.max(0, Math.min(100, Math.round(action.value)))
      }
      if (typeof action.muted === 'boolean') muted.value = action.muted
      break
    case 'mute':
      if (typeof action.muted === 'boolean') muted.value = action.muted
      break
    default:
      break
  }
}

function mountPlayerControls(): void {
  if (!caps.controls || !vbox?.player?.controls) return
  const token = ++controlsMountToken
  void vbox.player.controls
    .mount({ buttons: CONTROL_BUTTONS, ...buildControlsPatch() })
    .then((handle) => {
      if (disposed || token !== controlsMountToken) {
        void handle.destroy().catch(() => {})
        return
      }
      playerControls = handle
      playerControlsOff = handle.on('action', onPlayerControlAction)
      syncPlayerControls()
    })
    .catch(() => {
      // 宿主未提供控制条能力时保持无控制条；播放与手势切换仍可用。
    })
}

function unmountPlayerControls(): void {
  controlsMountToken += 1
  if (playerControlsOff) {
    try {
      playerControlsOff()
    } catch {
      // Listener already detached.
    }
    playerControlsOff = null
  }
  const handle = playerControls
  playerControls = null
  if (handle) void handle.destroy().catch(() => {})
}

/* ---------------- host danmaku overlay (vbox.danmaku) ---------------- */

function danmakuKeyOf(item: DanmakuItem): string {
  return item.id || `${item.offsetMs}:${item.text}`
}

function toSdkDanmakuItem(item: DanmakuItem): VBoxDanmakuItem {
  return {
    id: danmakuKeyOf(item),
    timeMs: Math.max(0, Math.floor(item.offsetMs)),
    text: item.text,
    mode: 'rtl',
  }
}

function danmakuVisible(): boolean {
  return danmakuEnabled.value && !commentsOpen.value
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function syncDanmakuSettings(): void {
  if (!danmakuHandle) return
  void danmakuHandle
    .update({
      enabled: danmakuVisible(),
      opacity: clampNumber(danmakuOpacity.value, 0.1, 1),
      speed: clampNumber(danmakuSpeed.value, 60, 320),
      fontSize: clampNumber(danmakuFontSize.value, 12, 30),
      area: danmakuArea.value,
    })
    .catch(() => {})
}

function syncDanmakuVisibility(): void {
  syncDanmakuSettings()
}

async function loadPreferences(): Promise<void> {
  const storage = vbox?.storage
  if (!storage || typeof storage.get !== 'function') return
  try {
    const raw = await storage.get<Record<string, unknown>>(PREFS_STORAGE_KEY)
    if (!raw || typeof raw !== 'object') return
    if (typeof raw.danmakuEnabled === 'boolean') danmakuEnabled.value = raw.danmakuEnabled
    if (typeof raw.danmakuOpacity === 'number' && Number.isFinite(raw.danmakuOpacity)) {
      danmakuOpacity.value = clampNumber(raw.danmakuOpacity, 0.1, 1)
    }
    if (typeof raw.danmakuSpeed === 'number' && Number.isFinite(raw.danmakuSpeed)) {
      danmakuSpeed.value = clampNumber(Math.round(raw.danmakuSpeed), 60, 320)
    }
    if (typeof raw.danmakuFontSize === 'number' && Number.isFinite(raw.danmakuFontSize)) {
      danmakuFontSize.value = clampNumber(Math.round(raw.danmakuFontSize), 12, 30)
    }
    if (
      raw.danmakuArea === 'quarter' ||
      raw.danmakuArea === 'half' ||
      raw.danmakuArea === 'threeQuarter' ||
      raw.danmakuArea === 'full'
    ) {
      danmakuArea.value = raw.danmakuArea
    } else if (raw.danmakuArea === 'most') {
      danmakuArea.value = 'quarter'
    }
    if (typeof raw.miniProgressEnabled === 'boolean') {
      miniProgressEnabled.value = raw.miniProgressEnabled
    }
  } catch {
    // 读取偏好失败时保持默认值。
  }
}

function scheduleSavePreferences(): void {
  if (prefsSaveTimer) clearTimeout(prefsSaveTimer)
  prefsSaveTimer = setTimeout(() => {
    prefsSaveTimer = null
    void savePreferences()
  }, 180)
}

async function savePreferences(): Promise<void> {
  const storage = vbox?.storage
  if (!storage || typeof storage.set !== 'function') return
  try {
    await storage.set(PREFS_STORAGE_KEY, {
      version: 1,
      danmakuEnabled: danmakuEnabled.value,
      danmakuOpacity: danmakuOpacity.value,
      danmakuSpeed: danmakuSpeed.value,
      danmakuFontSize: danmakuFontSize.value,
      danmakuArea: danmakuArea.value,
      miniProgressEnabled: miniProgressEnabled.value,
    })
  } catch {
    // 偏好保存失败不影响播放。
  }
}

function syncDanmakuItems(items: DanmakuItem[]): void {
  if (!danmakuHandle) return
  const next = items.map(toSdkDanmakuItem)
  const previous = lastSyncedDanmaku
  let append = previous.length > 0 && items.length > previous.length
  if (append) {
    for (let i = 0; i < previous.length; i += 1) {
      if (danmakuKeyOf(previous[i]) !== danmakuKeyOf(items[i])) {
        append = false
        break
      }
    }
  }
  lastSyncedDanmaku = items.slice()
  if (append) {
    const added = next.slice(previous.length)
    if (added.length) void danmakuHandle.addItems(added).catch(() => {})
    return
  }
  void danmakuHandle.setItems(next).catch(() => {})
}

function mountDanmakuOverlay(): void {
  if (!caps.danmaku || !vbox?.danmaku) return
  const token = ++danmakuMountToken
  void vbox.danmaku
    .mount({
      items: danmakuItems.value.map(toSdkDanmakuItem),
      enabled: danmakuVisible(),
      speed: clampNumber(danmakuSpeed.value, 60, 320),
      fontSize: clampNumber(danmakuFontSize.value, 12, 30),
      opacity: clampNumber(danmakuOpacity.value, 0.1, 1),
      area: danmakuArea.value,
    })
    .then((handle) => {
      if (disposed || token !== danmakuMountToken) {
        void handle.destroy().catch(() => {})
        return
      }
      danmakuHandle = handle
      lastSyncedDanmaku = []
      syncDanmakuItems(danmakuItems.value)
      syncDanmakuVisibility()
    })
    .catch(() => {
      // 宿主缺少 danmaku 能力时保持无弹幕叠加，不影响播放。
    })
}

function unmountDanmakuOverlay(): void {
  danmakuMountToken += 1
  const handle = danmakuHandle
  danmakuHandle = null
  lastSyncedDanmaku = []
  if (handle) void handle.destroy().catch(() => {})
}

watch(
  danmakuItems,
  (items) => {
    syncDanmakuItems(items)
  },
  { deep: false },
)

watch([danmakuEnabled, commentsOpen], () => {
  syncDanmakuSettings()
})

watch(
  [danmakuEnabled, danmakuOpacity, danmakuSpeed, danmakuFontSize, danmakuArea, miniProgressEnabled],
  () => {
    syncDanmakuSettings()
    syncPlayerControls()
    scheduleSavePreferences()
  },
)

watch(
  () => [
    feedVisible.value,
    currentDetail.value,
    currentEpisodeIndex.value,
    currentOptions.value,
    currentOption.value,
    loopEpisode.value,
    danmakuEnabled.value,
    miniProgressEnabled.value,
    introSec.value,
    outroSec.value,
    commentsOpen.value,
  ] as const,
  () => syncPlayerControls(),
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

function detachHandleOnly(): void {
  rawHandle = null
  const offs = handleOffs
  handleOffs = []
  for (const off of offs) {
    try {
      off()
    } catch {
      // Listener already detached.
    }
  }
}

async function stopHandleOnly(): Promise<void> {
  const handle = rawHandle
  detachHandleOnly()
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
    resetDanmaku()
  }
}

async function startEpisode(
  epIndex: number,
  startSec: number,
  token: number,
  autoAdvance = false,
): Promise<void> {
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
  const intro = introSec.value
  const effectiveStart = intro !== null && startSec < intro ? intro : startSec
  currentEpisodeIndex.value = epIndex
  detailLoading.value = false
  const cachedOptions = optionCache.get(ep.vid)
  // 已预解析的剧集直接进入打开播放阶段，不再显示“正在解析播放地址”
  episodeLoading.value = !(cachedOptions && cachedOptions.length) && !autoAdvance
  playError.value = ''
  outroFired = false
  playState.value = 'opening'
  currentTime.value = effectiveStart > 0 ? effectiveStart : 0
  duration.value = ep.duration || 0
  progressPercent.value = 0
  try {
    const options =
      cachedOptions && cachedOptions.length ? cachedOptions : await getOptions(ep.vid)
    if (token !== playToken) return
    currentOptions.value = options
    const option = chooseOption(options, preferredQuality.value)
    await startPlayback(option, ep, epIndex, effectiveStart, token)
  } catch (error) {
    if (token !== playToken) return
    playState.value = 'error'
    playError.value = errorMessage(error, '播放解析失败，请稍后重试')
  } finally {
    if (token === playToken) episodeLoading.value = false
  }
}

const prefetchedMedia = new Set<string>()
const prefetchFailedAt = new Map<string, number>()
const initialOpening = ref(false)
let firstActivationDone = false

/** 缓冲/打开提示延后 2 秒出现，避免缓存命中时一闪而过 */
const BUFFERING_OVERLAY_DELAY_MS = 2000
const showBufferingOverlay = ref(false)
let bufferingOverlayTimer: ReturnType<typeof setTimeout> | null = null
const bufferingPending = computed(
  () => detailLoading.value || episodeLoading.value || playState.value === 'opening',
)

watch(
  bufferingPending,
  (pending) => {
    if (bufferingOverlayTimer) {
      clearTimeout(bufferingOverlayTimer)
      bufferingOverlayTimer = null
    }
    if (!pending) {
      showBufferingOverlay.value = false
      return
    }
    if (showBufferingOverlay.value) return
    bufferingOverlayTimer = setTimeout(() => {
      bufferingOverlayTimer = null
      if (bufferingPending.value) showBufferingOverlay.value = true
    }, BUFFERING_OVERLAY_DELAY_MS)
  },
  { immediate: true },
)

watch(playState, (state) => {
  if (state !== 'opening' && state !== 'idle') {
    initialOpening.value = false
  }
})

function prefetchEpisodeMedia(option: PlaybackOption, title: string): void {
  const host = vbox?.player
  if (!host || typeof host.prefetch !== 'function' || !option.URL) return
  if (prefetchedMedia.has(option.URL)) return
  const failedAt = prefetchFailedAt.get(option.URL) || 0
  if (Date.now() - failedAt < NEXT_PREFETCH_RETRY_MS) return
  if (prefetchedMedia.size > 512) prefetchedMedia.clear()
  prefetchedMedia.add(option.URL)
  const source: VBoxPlaySource = { url: option.URL, title }
  if (option.Key) source.decryptKey = option.Key
  void host
    .prefetch(source)
    .then((started) => {
      if (started) {
        prefetchFailedAt.delete(option.URL)
      } else {
        prefetchedMedia.delete(option.URL)
        prefetchFailedAt.set(option.URL, Date.now())
      }
    })
    .catch(() => {
      prefetchedMedia.delete(option.URL)
      prefetchFailedAt.set(option.URL, Date.now())
    })
}

function prefetchNextEpisode(): void {
  const detail = currentDetail.value
  if (!detail || !autoNext.value || loopEpisode.value) return
  const index = currentEpisodeIndex.value
  if (index < 0 || index >= detail.episodes.length - 1) return
  const next = detail.episodes[index + 1]
  if (!next?.vid) return
  const nextTitle = `${detail.series.title || '红果短剧'} · 第${
    next.index > 0 ? next.index : index + 2
  }集`
  const applyOptions = (options: PlaybackOption[]) => {
    if (disposed || !options.length) return
    prefetchEpisodeMedia(chooseOption(options, preferredQuality.value), nextTitle)
  }
  const cached = optionCache.get(next.vid)
  if (cached && cached.length) {
    applyOptions(cached)
    return
  }
  const pending = optionPending.get(next.vid)
  if (pending) {
    void pending.then(applyOptions).catch(() => {})
    return
  }
  const now = Date.now()
  const lastAttempt = prefetchAttempts.get(next.vid) || 0
  if (now - lastAttempt < NEXT_PREFETCH_RETRY_MS) return
  if (prefetchAttempts.size > 256) prefetchAttempts.clear()
  prefetchAttempts.set(next.vid, now)
  // 预解析地址后真正下载/解密该集媒体到宿主缓存
  void getOptions(next.vid).then(applyOptions).catch(() => {})
}

function maybePrefetchNextEpisode(): void {
  const total = duration.value || currentOption.value?.Duration || 0
  if (total <= 0) return
  const remaining = total - currentTime.value
  if (remaining <= NEXT_PREFETCH_REMAINING_SEC || progressPercent.value >= 90) {
    prefetchNextEpisode()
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
      maybePrefetchNextEpisode()
      maybeLoadNextDanmaku()
      maybeTriggerOutro()
    }),
  )
  offs.push(
    handle.on('ended', () => {
      if (token !== playToken || rawHandle !== handle || endedOnce) return
      endedOnce = true
      playState.value = 'ended'
      progressPercent.value = 100
      persistCurrent()
      if (loopEpisode.value) {
        void replayCurrent()
      } else if (autoNext.value && currentEpisodeIndex.value < episodes.value.length - 1) {
        void switchEpisode(currentEpisodeIndex.value + 1, 0, true)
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
  const screen = screenEls.get(card.id) || null
  // 宿主没有 player.controls 时退回覆盖层播放，使用宿主播放器自带的原版控制条。
  const useEmbed = caps.embed && caps.controls && !!screen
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
  currentOption.value = option
  playState.value = handle.state || 'opening'
  currentTime.value = startSec > 0 ? startSec : 0
  duration.value = option.Duration || ep.duration || 0
  progressPercent.value =
    duration.value > 0 ? Math.max(0, Math.min(100, (currentTime.value / duration.value) * 100)) : 0
  lastSaveAt = Date.now()
  attachHandleEvents(handle, option, token)
  startDanmakuFor(ep, option.Duration || ep.duration || 0)
  scheduleNeighborPrefetch()
}

let neighborPrefetchTimer: ReturnType<typeof setTimeout> | null = null

function scheduleNeighborPrefetch(): void {
  if (neighborPrefetchTimer) clearTimeout(neighborPrefetchTimer)
  neighborPrefetchTimer = setTimeout(() => {
    neighborPrefetchTimer = null
    if (disposed || !feedVisible.value) return
    const queue = displayQueue.value
    const candidates = [displayIndex.value + 1, displayIndex.value + 2, displayIndex.value + 3]
      .map((index) => queue[index])
      .filter((card): card is FeedCard => !!card)
    void (async () => {
      for (const card of candidates) {
        if (disposed) return
        if (detailCache.has(card.id)) {
          await warmNeighborEpisode(card.id, detailCache.get(card.id)!)
          continue
        }
        try {
          const detail = await getDetail(card.id)
          if (disposed) return
          await warmNeighborEpisode(card.id, detail)
        } catch {
          // 邻页预热失败不影响当前播放
        }
      }
    })()
  }, 450)
}

async function warmNeighborEpisode(_cardId: string, detail: VideoDetail): Promise<void> {
  const episode = detail.episodes[0]
  if (!episode?.vid) return
  try {
    const options = await getOptions(episode.vid)
    if (disposed || !options.length) return
    prefetchEpisodeMedia(
      chooseOption(options, preferredQuality.value),
      `${detail.series.title || '红果短剧'} · 第${episode.index > 0 ? episode.index : 1}集`,
    )
  } catch {
    // 预热失败时真正切到该短剧仍会重新解析
  }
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
  initialOpening.value = !firstActivationDone
  firstActivationDone = true
  currentDetail.value = null
  currentEpisodeIndex.value = -1
  currentOptions.value = []
  currentOption.value = null
  currentTime.value = 0
  duration.value = 0
  progressPercent.value = 0
  introSec.value = null
  outroSec.value = null
  outroFired = false
  prefetchAttempts.clear()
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
  prefetchAttempts.clear()
  for (const ep of currentDetail.value?.episodes || []) optionCache.delete(ep.vid)
  await activateSlide(card.id)
}

async function switchEpisode(index: number, startSec = 0, autoAdvance = false): Promise<void> {
  const detail = currentDetail.value
  if (!detail || index < 0 || index >= detail.episodes.length) return
  if (index === currentEpisodeIndex.value && rawHandle && startSec === 0) return
  initialOpening.value = false
  if (currentEpisode.value) persistCurrent()
  const token = ++playToken
  // 只解绑旧句柄监听，不调用 stop：宿主的嵌入表面会复用同一个 mpv 实例
  // 直接替换媒体，自动切集时不会先收起视频洞再重新打开。
  detachHandleOnly()
  if (token !== playToken) return
  await startEpisode(index, startSec, token, autoAdvance)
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
      initialOpening.value = false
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

async function replayCurrent(): Promise<void> {
  const detail = currentDetail.value
  if (!detail?.episodes.length) return
  const index = Math.max(0, currentEpisodeIndex.value)
  initialOpening.value = false
  persistCurrent()
  const token = ++playToken
  await stopHandleOnly()
  if (token !== playToken) return
  outroFired = false
  await startEpisode(index, 0, token)
}

async function changeQuality(option: PlaybackOption): Promise<void> {
  const ep = currentEpisode.value
  if (!ep) return
  if (currentOption.value?.URL === option.URL) return
  preferredQuality.value = option.Quality || ''
  initialOpening.value = false
  const time = currentTime.value
  persistCurrent()
  const token = ++playToken
  await stopHandleOnly()
  if (token !== playToken) return
  currentOption.value = option
  await startPlayback(option, ep, currentEpisodeIndex.value, time, token)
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
    if (tab !== '16' && categoryPlaying.value) categoryPlaying.value = false
    schedulePersistFeedState()
  },
)

watch(recommendIndex, () => {
  if (activeTab.value === '16') schedulePersistFeedState()
})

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
  persistFeedState()
}

onMounted(() => {
  disposed = false
  mountPlayerControls()
  mountDanmakuOverlay()
  void loadPreferences()
  const directPlay = !!props.playId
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
  void (async () => {
    if (!directPlay) {
      const restored = await restoreFeedState()
      if (disposed) return
      if (!restored) {
        await restoreLatestWatchedCard()
        if (disposed) return
      }
    }
    ensureTabLoaded(activeTab.value)
    if (activeTab.value === '16') ensureTabLoaded('16')
  })()
  void refreshAuth()
  window.addEventListener('vbox:controls-visible', onHostControlsVisible)
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)
})

onBeforeUnmount(() => {
  disposed = true
  playToken += 1
  unmountPlayerControls()
  unmountDanmakuOverlay()
  persistCurrent()
  persistFeedState()
  void savePreferences()
  window.removeEventListener('vbox:controls-visible', onHostControlsVisible)
  if (scrollTimer) clearTimeout(scrollTimer)
  if (bufferingOverlayTimer) clearTimeout(bufferingOverlayTimer)
  if (prefsSaveTimer) clearTimeout(prefsSaveTimer)
  if (feedPersistTimer) clearTimeout(feedPersistTimer)
  if (neighborPrefetchTimer) clearTimeout(neighborPrefetchTimer)
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
  void stopHandleOnly()
  resetDanmaku()
})

</script>

<template>
  <section
    class="hg-home"
    :class="{
      'is-cover-view': !feedVisible,
      'is-ui-hidden': !controlsVisible && feedVisible,
      'is-video-opening': videoOpening && initialOpening,
    }"
  >
    <div v-if="!available" class="hg-no-host">
      <span class="hg-no-host-mark"><AppIcon name="clapperboard" :size="30" /></span>
      <h1>未检测到 VBox 宿主</h1>
      <p>请在 VBox 中通过插件管理安装并打开本插件，即可使用沉浸式短剧播放。</p>
    </div>

    <template v-else>
      <FeedTopBar
        :active-tab="activeTab"
        :tabs="TABS"
        @select="selectTab"
        @search="goSearch"
        @mine="goMine"
      />

      <CoverWall
        v-if="!feedVisible"
        :items="activeCoverItems"
        :loading="activeCoverState.loading"
        :loading-more="activeCoverState.loadingMore"
        :loaded="activeCoverState.loaded"
        :error="activeCoverState.error"
        :more-error="activeCoverState.moreError"
        :has-more="activeCoverState.hasMore"
        @play="playFromCover"
        @retry="retryTab(activeTab)"
        @load-more="loadMore(activeTab, $event)"
      />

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
              v-if="index !== displayIndex || !videoVisible"
              class="hg-feed-poster"
              :class="{ 'is-blackout': index === displayIndex }"
            >
              <MediaCover
                v-if="index !== displayIndex"
                :src="item.cover"
                :alt="`${item.title} 封面`"
                fill
                icon="clapperboard"
              />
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
            <AppIcon name="play" :size="30" />
            <p>暂无推荐短剧</p>
            <button type="button" class="hg-primary-btn" @click="retryTab('16')">换一批</button>
          </template>
        </div>

        <template v-if="currentCard">
          <ImmersiveActionRail
            :liked="currentLiked"
            :favorited="currentFavorited"
            :danmaku-enabled="danmakuEnabled"
            :like-busy="likeBusy"
            :favorite-busy="favoriteBusy"
            @like="toggleLike"
            @favorite="toggleFavorite"
            @comment="openComments"
            @danmaku="toggleDanmaku"
          />

          <FeedMetaPanel
            :title="currentDetail ? currentSeriesTitle : '正在加载短剧…'"
            :description="currentDetail ? currentDescription : '正在获取短剧信息与分集列表'"
            :tags="currentTags"
            :episode-number="currentEpisode ? currentEpisodeValueNumber() : 0"
          />


          <div
            v-if="showBufferingOverlay"
            class="hg-buffering"
            role="status"
          >
            <AppIcon name="loader" :size="20" class="hg-spin" />
            <span>
              {{ detailLoading ? '正在加载短剧…' : episodeLoading ? '正在解析播放地址…' : '正在打开视频…' }}
            </span>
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

          <div
            v-if="currentOption && miniProgressEnabled && !controlsVisible"
            class="hg-mini-progress"
            role="progressbar"
            aria-label="播放进度"
            :aria-valuemin="0"
            :aria-valuemax="100"
            :aria-valuenow="Math.round(progressPercent)"
          >
            <div class="hg-mini-progress-fill" :style="{ width: `${progressPercent}%` }"></div>
          </div>
        </template>

        <div v-else-if="tabStates['16'].loading || !feedReady" class="hg-feed-state">
          <AppIcon name="loader" :size="30" class="hg-spin" />
          <p>{{ feedReady ? '正在准备推荐短剧…' : '当前 VBox 缺少网络或加密原语能力' }}</p>
        </div>
      </template>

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
