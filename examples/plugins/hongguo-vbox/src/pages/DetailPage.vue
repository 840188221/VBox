<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Series detail page (M2): catalogue metadata, episode picker and in-page /
// overlay playback with optional auto-next. All network and player calls go
// through the VBox SDK.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElOption,
  ElSelect,
  ElSkeleton,
  ElSkeletonItem,
  ElTag,
} from 'element-plus'
import AppIcon from '../components/AppIcon.vue'
import MediaCover from '../components/MediaCover.vue'
import type { Episode, VideoDetail } from '../api/types'
import {
  buildTitle,
  codecLabel,
  formatCount,
  formatDuration,
  formatHostError,
  friendlyError,
  qualityLabel,
} from '../format'
import type { HttpFn, PlaybackOption } from '../protocol/types'
import { createResolver, type Resolver } from '../protocol/resolver'
import {
  loadFavoriteIds,
  loadLikes,
  setFavorite,
  setSeriesLike,
} from '../services/account'
import { friendlyServiceError } from '../services/app-response'
import { loadVideoDetail } from '../services/detail'
import { uploadProgress } from '../services/history-sync'
import { createVboxHttp, getVbox } from '../vbox-client'

const props = withDefaults(
  defineProps<{
    seriesId: string
    initialVid?: string
    start?: string
    requestKey?: string
  }>(),
  { initialVid: '', start: '', requestKey: '' },
)

interface DetailPlaySession {
  vid: string
  episodeIndex: number
  option: PlaybackOption
  options: PlaybackOption[]
  embedded: boolean
  state: VBoxPlaybackState
  muted: boolean
}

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
  player: available && (supports('player.overlay') || supports('player.embed')),
  embed: available && supports('player.embed'),
  auth: available && supports('auth.login') && !!vbox?.auth,
}
const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null
const resolver: Resolver | null = http && caps.crypto ? createResolver(http) : null

const detail = ref<VideoDetail | null>(null)
const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const selectedIndex = ref(0)
const seriesId = computed(() => String(props.seriesId ?? '').trim())
const validId = computed(() => /^[1-9][0-9]{0,29}$/.test(seriesId.value))
const selectedEpisode = computed<Episode | null>(() => {
  const episodes = detail.value?.episodes ?? []
  return episodes[selectedIndex.value] ?? episodes[0] ?? null
})

let disposed = false
let loadToken = 0

/* ---------------- auth reactions (favorite / like) ---------------- */

const authChecked = ref(false)
const loggedIn = ref(false)
const favorited = ref(false)
const liked = ref(false)
const favoriteBusy = ref(false)
const likeBusy = ref(false)

function resetReactionState(): void {
  authChecked.value = false
  loggedIn.value = false
  favorited.value = false
  liked.value = false
}

async function refreshReactionState(): Promise<void> {
  const host = vbox
  const client = http
  if (!host || !caps.auth || !client || !caps.crypto) {
    authChecked.value = true
    return
  }
  try {
    const status = await host.auth.status()
    if (disposed) return
    loggedIn.value = !!status?.loggedIn
  } catch {
    if (disposed) return
    loggedIn.value = false
  }
  authChecked.value = true
  const id = seriesId.value
  if (!loggedIn.value || !validId.value) {
    favorited.value = false
    liked.value = false
    return
  }
  const now = Date.now()
  const [favResult, likeResult] = await Promise.allSettled([
    loadFavoriteIds(client, now),
    loadLikes(client, 0, 50, now),
  ])
  if (disposed || id !== seriesId.value) return
  if (favResult.status === 'fulfilled') favorited.value = favResult.value.has(id)
  if (likeResult.status === 'fulfilled') {
    liked.value = likeResult.value.items.some((item) => item.id === id)
  }
}

function goMine(): void {
  disposePlaybackSync()
  if (typeof location !== 'undefined') location.hash = '#/mine'
}

async function toggleFavorite(): Promise<void> {
  const client = http
  const id = seriesId.value
  if (!client || !caps.crypto || !loggedIn.value || favoriteBusy.value) return
  favoriteBusy.value = true
  try {
    const next = !favorited.value
    await setFavorite(client, id, next, Date.now())
    if (disposed) return
    favorited.value = next
    toast(next ? '已收藏该剧' : '已取消收藏', 'success')
  } catch (failure) {
    if (!disposed) {
      toast(`收藏操作失败：${friendlyServiceError(failure, '请稍后重试')}`, 'error')
    }
  } finally {
    if (!disposed) favoriteBusy.value = false
  }
}

async function toggleLike(): Promise<void> {
  const client = http
  const id = seriesId.value
  if (!client || !caps.crypto || !loggedIn.value || likeBusy.value) return
  likeBusy.value = true
  try {
    const next = !liked.value
    const videoId = selectedEpisode.value?.vid || ''
    await setSeriesLike(client, { seriesId: id, videoId: videoId || undefined, liked: next }, Date.now())
    if (disposed) return
    liked.value = next
    toast(next ? '已点赞该剧' : '已取消点赞', 'success')
  } catch (failure) {
    if (!disposed) {
      toast(`点赞操作失败：${friendlyServiceError(failure, '请稍后重试')}`, 'error')
    }
  } finally {
    if (!disposed) likeBusy.value = false
  }
}

function resetDetail(): void {
  detail.value = null
  loaded.value = false
  selectedIndex.value = 0
}

async function loadDetail(): Promise<void> {
  disposePlaybackSync()
  playError.value = ''
  resolving.value = false
  const host = http
  const id = seriesId.value
  const token = ++loadToken
  detail.value = null
  loading.value = false
  loaded.value = false
  error.value = ''
  selectedIndex.value = 0
  resetReactionState()
  if (!validId.value) {
    error.value = '剧集编号无效，无法加载剧集详情。'
    loaded.value = true
    return
  }
  if (!host || !caps.crypto) {
    error.value = '当前 VBox 缺少网络或加密原语能力（net / crypto），无法加载剧集详情。'
    loaded.value = true
    return
  }
  loading.value = true
  try {
    const result = await loadVideoDetail(host, id, Date.now())
    if (disposed || token !== loadToken) return
    detail.value = result.detail
    const wanted = props.initialVid.trim()
    const match = wanted ? result.detail.episodes.findIndex((ep) => ep.vid === wanted) : -1
    selectedIndex.value = match >= 0 ? match : 0
    loaded.value = true
    void refreshReactionState()
  } catch (failure) {
    if (disposed || token !== loadToken) return
    resetDetail()
    error.value = friendlyServiceError(failure, '加载剧集详情失败，请稍后重试。')
    loaded.value = true
  } finally {
    if (!disposed && token === loadToken) loading.value = false
  }
}

/* ---------------- helpers ---------------- */

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break playback.
  }
}

function episodeNumber(ep: Episode | null | undefined, fallbackIndex: number): number {
  const index = Math.floor(Number(ep?.index) || 0)
  return index > 0 ? index : fallbackIndex + 1
}

function episodeLabel(ep: Episode, index: number): string {
  return `第 ${episodeNumber(ep, index)} 集`
}

function optionKey(option: PlaybackOption): string {
  return `${option.Quality}|${option.Codec}|${option.Width}x${option.Height}|${option.URL}`
}

function optionLabel(option: PlaybackOption): string {
  return `${qualityLabel(option)} · ${codecLabel(option.Codec)}`
}

function choosePreferredOption(options: PlaybackOption[]): PlaybackOption {
  return options.find((option) => codecLabel(option.Codec) === 'H.264') ?? options[0]
}

function playbackStateLabel(value: VBoxPlaybackState): string {
  const labels: Record<VBoxPlaybackState, string> = {
    idle: '空闲',
    opening: '打开中',
    playing: '播放中',
    paused: '已暂停',
    ended: '已播放完',
    error: '播放出错',
  }
  return labels[value] || value
}

function goSearch(): void {
  disposePlaybackSync()
  if (typeof location !== 'undefined') location.hash = '#/search'
}

function goParseEpisode(ep: Episode | null): void {
  if (!ep || !ep.vid || typeof location === 'undefined') return
  disposePlaybackSync()
  location.hash = `#/parse?vid=${encodeURIComponent(ep.vid)}&auto=1`
}

/* ---------------- playback ---------------- */

const playSession = ref<DetailPlaySession | null>(null)
const playerScreen = ref<HTMLElement | null>(null)
const resolving = ref(false)
const playError = ref('')
const autoNext = ref(true)
let activeHandle: VBoxPlaybackHandle | null = null
let handleOffs: Array<() => void> = []
let playToken = 0
let lastProgress: { time: number; duration: number | null } | null = null
let lastProgressVid = ''
let resumeConsumed = ''

const resumeStartSec = computed(() => {
  const value = Math.floor(Number(props.start) || 0)
  return Number.isFinite(value) && value > 0 ? value : 0
})

function syncProgress(session: DetailPlaySession): void {
  const client = http
  const data = detail.value
  const progress = lastProgress
  if (!loggedIn.value || !client || !caps.crypto || !data || !progress) return
  if (lastProgressVid !== session.vid) return
  if (!Number.isFinite(progress.time) || progress.time <= 0) return
  const duration =
    progress.duration && progress.duration > 0 ? progress.duration : session.option.Duration
  if (!duration || duration <= 0) return
  const episode = data.episodes[session.episodeIndex]
  const episodeIndex = episode && episode.index > 0 ? episode.index - 1 : session.episodeIndex
  const entry = {
    seriesId: data.series.id,
    episodeId: session.vid,
    episodeIndex,
    episodeCount: data.series.episodeCount || data.episodes.length,
    positionMs: Math.max(0, Math.floor(progress.time * 1000)),
    durationMs: Math.max(0, Math.floor(duration * 1000)),
    updatedAtMs: Date.now(),
  }
  void uploadProgress(client, entry, entry.updatedAtMs).catch(() => undefined)
}

const optionModel = computed({
  get: () => (playSession.value ? optionKey(playSession.value.option) : ''),
  set: (key: string) => {
    void switchOption(key)
  },
})

const primaryLabel = computed(() => {
  const ep = selectedEpisode.value
  const session = playSession.value
  if (!ep) return '播放'
  const number = episodeNumber(ep, selectedIndex.value)
  if (session && session.vid === ep.vid) {
    if (session.state === 'playing') return '暂停'
    if (session.state === 'opening') return '打开中…'
    if (session.state === 'paused') return '继续播放'
    if (session.state === 'ended') return `重新播放第 ${number} 集`
  }
  return `播放第 ${number} 集`
})

const primaryIcon = computed(() => {
  const session = playSession.value
  const ep = selectedEpisode.value
  return session && ep && session.vid === ep.vid && session.state === 'playing' ? 'pause' : 'play'
})

function clearHandleListeners(): void {
  const offs = handleOffs
  handleOffs = []
  for (const off of offs) {
    try {
      off()
    } catch {
      // Listener was already detached.
    }
  }
}

function disposePlaybackSync(): void {
  const handle = activeHandle
  const session = playSession.value
  if (session) syncProgress(session)
  activeHandle = null
  clearHandleListeners()
  playToken += 1
  playSession.value = null
  if (handle) {
    try {
      void Promise.resolve(handle.stop()).catch(() => undefined)
    } catch {
      // Handle already released by the host.
    }
  }
}

async function stopPlayback(): Promise<void> {
  const handle = activeHandle
  const session = playSession.value
  if (session) syncProgress(session)
  activeHandle = null
  clearHandleListeners()
  playToken += 1
  playSession.value = null
  if (handle) {
    try {
      await handle.stop()
    } catch {
      // Ignore stop failures during teardown.
    }
  }
}

async function stopPlaybackClick(): Promise<void> {
  await stopPlayback()
  resolving.value = false
  playError.value = ''
}

async function togglePlayback(): Promise<void> {
  const handle = activeHandle
  if (!handle) return
  try {
    await handle.toggle()
  } catch (failure) {
    toast(`播放控制失败：${formatHostError(failure)}`, 'error')
  }
}

async function toggleMute(): Promise<void> {
  const handle = activeHandle
  if (!handle || !playSession.value) return
  const next = !playSession.value.muted
  try {
    await handle.setMuted(next)
    if (playSession.value) playSession.value = { ...playSession.value, muted: next }
  } catch (failure) {
    toast(`静音切换失败：${formatHostError(failure)}`, 'error')
  }
}

function toggleAutoNext(): void {
  autoNext.value = !autoNext.value
}

function maybeAutoNext(session: DetailPlaySession): void {
  if (!autoNext.value || disposed || resolving.value) return
  const episodes = detail.value?.episodes ?? []
  const nextIndex = session.episodeIndex + 1
  if (nextIndex >= episodes.length) {
    toast('已播放完全部剧集', 'info')
    return
  }
  selectedIndex.value = nextIndex
  void resolveAndPlay(nextIndex)
}

async function beginPlayback(
  ep: Episode,
  index: number,
  option: PlaybackOption,
  options: PlaybackOption[],
): Promise<void> {
  const host = vbox
  if (!host) return
  await stopPlayback()
  const token = ++playToken
  playError.value = ''
  lastProgress = null
  lastProgressVid = ep.vid
  const embed = caps.embed
  playSession.value = {
    vid: ep.vid,
    episodeIndex: index,
    option,
    options,
    embedded: embed,
    state: 'opening',
    muted: false,
  }
  if (embed) await nextTick()
  if (disposed || token !== playToken) return
  const source: VBoxPlaySource = { url: option.URL, title: buildTitle(ep.vid, option) }
  if (option.Key) source.decryptKey = option.Key
  if (ep.vid === props.initialVid.trim() && resumeStartSec.value > 0 && resumeConsumed !== ep.vid) {
    source.startSec = resumeStartSec.value
    resumeConsumed = ep.vid
  }
  const screen = embed ? playerScreen.value : null
  const useEmbed = !!(embed && screen)
  if (embed && !screen && playSession.value) {
    playSession.value = { ...playSession.value, embedded: false }
  }
  try {
    let handle: VBoxPlaybackHandle
    try {
      handle =
        useEmbed && screen
          ? await host.player.play(source, { element: screen })
          : await host.player.play(source)
    } catch (failure) {
      const code = (failure as { code?: unknown } | null)?.code
      if (useEmbed && (code === 'E_NOT_SUPPORTED' || code === 'E_INVALID_ARGUMENT')) {
        if (disposed || token !== playToken) return
        if (playSession.value) playSession.value = { ...playSession.value, embedded: false }
        toast('当前 VBox 页面内嵌播放不可用，已切换为覆盖层播放。', 'warning')
        handle = await host.player.play(source)
      } else {
        throw failure
      }
    }
    if (disposed || token !== playToken) {
      try {
        await handle.stop()
      } catch {
        // Ignore stale handle teardown errors.
      }
      return
    }
    activeHandle = handle
    handleOffs.push(
      handle.on('state', (nextState: VBoxPlaybackState) => {
        if (token !== playToken || !playSession.value) return
        playSession.value = { ...playSession.value, state: nextState }
        if (nextState === 'paused' && playSession.value) syncProgress(playSession.value)
      }),
      handle.on('progress', (progress: VBoxPlaybackProgress) => {
        if (token !== playToken) return
        lastProgress = { time: progress.time, duration: progress.duration }
        lastProgressVid = ep.vid
      }),
      handle.on('ended', () => {
        if (token !== playToken || !playSession.value) return
        const endedSession: DetailPlaySession = { ...playSession.value, state: 'ended' }
        syncProgress(endedSession)
        playSession.value = endedSession
        maybeAutoNext(endedSession)
      }),
      handle.on('error', (failure: VBoxError) => {
        if (token !== playToken) return
        if (playSession.value) playSession.value = { ...playSession.value, state: 'error' }
        toast(`播放失败：${formatHostError(failure)}`, 'error')
      }),
    )
    if (playSession.value && handle.state) {
      playSession.value = { ...playSession.value, state: handle.state }
    }
  } catch (failure) {
    if (disposed || token !== playToken) return
    activeHandle = null
    clearHandleListeners()
    playSession.value = null
    playError.value = `播放失败：${formatHostError(failure)}`
    toast(`播放失败：${formatHostError(failure)}`, 'error')
  }
}

async function switchOption(key: string): Promise<void> {
  const session = playSession.value
  if (!session || resolving.value || optionKey(session.option) === key) return
  const next = session.options.find((option) => optionKey(option) === key)
  const ep = detail.value?.episodes[session.episodeIndex]
  if (!next || !ep) return
  await beginPlayback(ep, session.episodeIndex, next, session.options)
}

async function resolveAndPlay(index: number): Promise<void> {
  const host = vbox
  const runner = resolver
  const data = detail.value
  if (!host || !data) return
  if (!caps.player) {
    toast('当前 VBox 不支持播放器能力，无法播放。', 'warning')
    return
  }
  if (resolving.value) return
  const ep = data.episodes[index]
  if (!ep || !ep.vid) {
    playError.value = '该分集缺少视频编号，无法播放。'
    return
  }
  if (!caps.net || !caps.crypto || !runner) {
    playError.value = '当前 VBox 缺少网络或加密原语能力（net / crypto），无法解析分集播放地址。'
    return
  }
  selectedIndex.value = index
  disposePlaybackSync()
  const token = ++playToken
  resolving.value = true
  playError.value = ''
  try {
    const result = await runner.resolve({
      vid: ep.vid,
      codec_mode: 'default',
      content_type: '1004',
    })
    if (disposed || token !== playToken) return
    if (!('options' in result)) {
      playError.value = friendlyError(result.error_code)
      return
    }
    if (!result.options.length) {
      playError.value = friendlyError('VIDEO_MODEL_LIST_EMPTY')
      return
    }
    const option = choosePreferredOption(result.options)
    resolving.value = false
    await beginPlayback(ep, index, option, result.options)
  } catch (failure) {
    if (disposed || token !== playToken) return
    playError.value = friendlyServiceError(failure, friendlyError('RESOLVER_SCRIPT_FAILED'))
  } finally {
    if (!disposed && token === playToken) resolving.value = false
  }
}

async function onPrimaryPlay(index: number): Promise<void> {
  const data = detail.value
  const ep = data?.episodes[index]
  if (!ep) return
  selectedIndex.value = index
  const session = playSession.value
  if (session && session.vid === ep.vid && activeHandle) {
    if (session.state === 'ended' || session.state === 'error') {
      await resolveAndPlay(index)
    } else {
      await togglePlayback()
    }
    return
  }
  await resolveAndPlay(index)
}

watch(seriesId, () => {
  void loadDetail()
})

onMounted(() => {
  void loadDetail()
})

onBeforeUnmount(() => {
  disposed = true
  loadToken += 1
  disposePlaybackSync()
})
</script>

<template>
  <section class="detail-page stack" aria-labelledby="detail-heading">
    <div v-if="!available" class="stack">
      <ElAlert
        type="warning"
        :closable="false"
        show-icon
        title="无法加载剧集详情"
        description="未检测到 VBox 宿主，请在 VBox 中打开本插件。"
      />
    </div>

    <template v-else>
      <section v-if="loading" class="card state-card detail-loading" aria-busy="true" aria-label="正在加载剧集详情">
        <ElSkeleton animated>
          <template #template>
            <div class="detail-skeleton-layout">
              <ElSkeletonItem variant="image" class="detail-skeleton-cover" />
              <div class="detail-skeleton-body">
                <ElSkeletonItem variant="h1" style="width: 52%" />
                <ElSkeletonItem variant="text" style="width: 34%" />
                <ElSkeletonItem variant="text" style="width: 92%" />
                <ElSkeletonItem variant="text" style="width: 78%" />
                <ElSkeletonItem variant="button" style="width: 132px" />
              </div>
            </div>
          </template>
        </ElSkeleton>
      </section>

      <section v-else-if="error && !detail" class="card state-card" role="alert">
        <ElAlert
          type="error"
          :closable="false"
          show-icon
          title="加载剧集详情失败"
          :description="error"
        />
        <div class="state-actions">
          <ElButton @click="goSearch">
            <AppIcon name="arrowLeft" :size="16" />
            <span>返回搜索</span>
          </ElButton>
          <ElButton
            v-if="validId && caps.net && caps.crypto"
            type="primary"
            @click="loadDetail"
          >
            <AppIcon name="refresh" :size="16" />
            <span>重新加载</span>
          </ElButton>
        </div>
      </section>

      <template v-else-if="detail && loaded">
        <header class="detail-hero card">
          <div class="detail-cover">
            <MediaCover :src="detail.series.cover" :alt="`${detail.series.title} 封面`" />
          </div>
          <div class="detail-info">
            <div class="detail-topline">
              <span class="eyebrow">
                <AppIcon name="film" :size="14" />
                剧集详情
              </span>
              <ElButton size="small" @click="goSearch">
                <AppIcon name="arrowLeft" :size="15" />
                <span>返回搜索</span>
              </ElButton>
            </div>
            <h1 id="detail-heading" class="page-title detail-title">{{ detail.series.title }}</h1>
            <div class="detail-chips">
              <ElTag size="small" effect="dark" round class="feed-badge">
                {{ detail.status }}
              </ElTag>
              <ElTag
                v-if="detail.series.episodeCount"
                size="small"
                effect="plain"
                round
                class="feed-tag"
              >
                {{ detail.series.badge || `全 ${detail.series.episodeCount} 集` }}
              </ElTag>
              <ElTag
                v-for="tag in detail.series.tags"
                :key="tag"
                size="small"
                effect="plain"
                round
                class="feed-tag"
              >
                {{ tag }}
              </ElTag>
            </div>
            <p class="meta">
              剧集 ID <code class="mono">{{ detail.series.id }}</code>
              · 播放 {{ formatCount(detail.playCount) }}
              · 追剧 {{ formatCount(detail.followedCount) }}
              <template v-if="detail.copyright"> · {{ detail.copyright }}</template>
            </p>
            <p v-if="detail.categories.length" class="meta">
              类型：{{ detail.categories.join(' · ') }}
            </p>
            <div v-if="caps.auth && authChecked" class="detail-reactions">
              <template v-if="loggedIn">
                <ElButton
                  size="small"
                  :type="favorited ? 'primary' : 'default'"
                  :plain="!favorited"
                  :loading="favoriteBusy"
                  @click="toggleFavorite"
                >
                  <AppIcon name="bookmark" :size="15" />
                  <span>{{ favorited ? '已收藏' : '收藏' }}</span>
                </ElButton>
                <ElButton
                  size="small"
                  :type="liked ? 'primary' : 'default'"
                  :plain="!liked"
                  :loading="likeBusy"
                  @click="toggleLike"
                >
                  <AppIcon name="heart" :size="15" />
                  <span>{{ liked ? '已点赞' : '点赞' }}</span>
                </ElButton>
              </template>
              <ElButton v-else size="small" @click="goMine">
                <AppIcon name="user" :size="15" />
                <span>登录后可收藏与点赞</span>
              </ElButton>
            </div>
            <p class="body-text detail-desc">{{ detail.series.description || '暂无剧情简介。' }}</p>
            <div v-if="detail.celebrities.length" class="detail-celebs" aria-label="演职人员">
              <div
                v-for="celebrity in detail.celebrities.slice(0, 6)"
                :key="`${celebrity.name}|${celebrity.role}`"
                class="detail-celeb"
              >
                <span class="badge">{{ celebrity.role || '演员' }}</span>
                <strong>{{ celebrity.name }}</strong>
                <span v-if="celebrity.intro" class="meta">{{ celebrity.intro }}</span>
              </div>
            </div>
          </div>
        </header>

        <p v-if="!caps.player" class="card warn-banner" role="status">
          当前 VBox 宿主未提供播放器能力，播放按钮已禁用。
        </p>
        <p v-if="!caps.net || !caps.crypto" class="card warn-banner" role="status">
          当前 VBox 宿主缺少网络或加密原语能力，无法解析播放地址。
        </p>

        <section class="card detail-episodes" aria-labelledby="episodes-heading">
          <div class="section-head">
            <div>
              <h2 id="episodes-heading" class="section-title">选集</h2>
              <p class="meta">
                共 {{ detail.episodes.length }} 集
                <template v-if="selectedEpisode">
                  · 已选第 {{ episodeNumber(selectedEpisode, selectedIndex) }} 集
                </template>
              </p>
            </div>
            <div class="episode-actions">
              <ElButton
                type="primary"
                class="episode-play-btn"
                :loading="resolving"
                :disabled="!caps.player || !caps.net || !caps.crypto || !selectedEpisode"
                @click="onPrimaryPlay(selectedIndex)"
              >
                <AppIcon
                  v-if="!resolving"
                  :name="primaryIcon"
                  :size="15"
                  :filled="primaryIcon === 'play'"
                />
                <span>{{ primaryLabel }}</span>
              </ElButton>
              <ElButton
                :disabled="!selectedEpisode || !selectedEpisode.vid"
                @click="goParseEpisode(selectedEpisode)"
              >
                <AppIcon name="wand" :size="15" />
                <span>解析此视频</span>
              </ElButton>
            </div>
          </div>

          <div class="episode-grid" role="list" aria-label="分集列表">
            <ElButton
              v-for="(episode, index) in detail.episodes"
              :key="episode.vid"
              role="listitem"
              size="small"
              class="episode-chip"
              :class="{ 'is-selected': selectedIndex === index }"
              :type="selectedIndex === index ? 'primary' : 'default'"
              :aria-pressed="selectedIndex === index"
              :title="episode.title || episodeLabel(episode, index)"
              @click="selectedIndex = index"
            >
              {{ episodeLabel(episode, index) }}
            </ElButton>
          </div>

          <div v-if="selectedEpisode" class="episode-detail">
            <div class="episode-detail-main">
              <strong class="episode-detail-title">
                {{ selectedEpisode.title || `${episodeLabel(selectedEpisode, selectedIndex)}` }}
              </strong>
              <p class="meta">
                时长 {{ formatDuration(selectedEpisode.duration) }}
                · 评论 {{ formatCount(selectedEpisode.commentCount) }}
                · 点赞 {{ formatCount(selectedEpisode.diggCount) }}
              </p>
            </div>
            <span class="mono meta">视频 ID {{ selectedEpisode.vid }}</span>
          </div>
        </section>

        <section
          v-if="resolving || playError || playSession"
          class="card player-panel detail-player"
          aria-label="播放器"
        >
          <div v-if="resolving" class="loading-card" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <div>
              <strong>正在解析第 {{ episodeNumber(selectedEpisode, selectedIndex) }} 集…</strong>
              <p class="meta">正在获取可用清晰度，最长可能需要约 30 秒。</p>
            </div>
          </div>

          <template v-else-if="playError && !playSession">
            <ElAlert
              type="error"
              :closable="false"
              show-icon
              title="播放失败"
              :description="playError"
            />
            <div class="state-actions">
              <ElButton
                type="primary"
                :loading="resolving"
                :disabled="!caps.player || !caps.net || !caps.crypto"
                @click="onPrimaryPlay(selectedIndex)"
              >
                <AppIcon name="refresh" :size="16" />
                <span>重试</span>
              </ElButton>
              <ElButton @click="stopPlaybackClick">关闭</ElButton>
            </div>
          </template>

          <template v-else-if="playSession">
            <div class="section-head">
              <div>
                <h2 class="section-title">
                  第
                  {{ episodeNumber(detail.episodes[playSession.episodeIndex], playSession.episodeIndex) }}
                  集 · {{ qualityLabel(playSession.option) }} ·
                  {{ codecLabel(playSession.option.Codec) }}
                </h2>
                <p class="meta">
                  视频 ID <span class="mono">{{ playSession.vid }}</span> ·
                  {{ playSession.embedded ? '页面内嵌播放' : 'VBox 覆盖层播放' }} ·
                  {{ playbackStateLabel(playSession.state) }} · 连播{{ autoNext ? '开' : '关' }}
                </p>
              </div>
              <div class="player-controls">
                <ElSelect
                  v-if="playSession.options.length > 1"
                  v-model="optionModel"
                  size="small"
                  class="player-option-select"
                  aria-label="清晰度"
                  :disabled="resolving"
                >
                  <ElOption
                    v-for="option in playSession.options"
                    :key="optionKey(option)"
                    :label="optionLabel(option)"
                    :value="optionKey(option)"
                  />
                </ElSelect>
                <ElButton type="primary" @click="togglePlayback">
                  {{ playSession.state === 'playing' ? '暂停' : '播放' }}
                </ElButton>
                <ElButton @click="toggleMute">
                  {{ playSession.muted ? '取消静音' : '静音' }}
                </ElButton>
                <ElButton @click="toggleAutoNext">连播{{ autoNext ? '开' : '关' }}</ElButton>
                <ElButton @click="stopPlaybackClick">停止</ElButton>
              </div>
            </div>

            <div v-if="playSession.embedded" class="player-stage">
              <div ref="playerScreen" class="player-screen" aria-hidden="true"></div>
            </div>
            <div v-else class="player-overlay-note">
              当前 VBox 未启用页面内嵌播放（player.embed），已使用 VBox 覆盖层播放；可在宿主覆盖层或上方按钮控制播放。连播开启时本集结束会自动解析并播放下一集。
            </div>
            <p v-if="playSession.embedded" class="hint">
              原生 mpv 画面绘制在透明矩形区域；离开页面或停止播放时释放句柄。连播开启时本集结束会自动解析并播放下一集。
            </p>
          </template>
        </section>
      </template>
    </template>
  </section>
</template>
