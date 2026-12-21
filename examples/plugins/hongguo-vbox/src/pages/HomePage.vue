<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Home / recommendation feed page (M1): official single-column feed tabs,
// signed requests, skeleton/empty/error states and incremental continuation.
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElSkeleton,
  ElSkeletonItem,
  ElTabPane,
  ElTabs,
  ElTag,
} from 'element-plus'
import AppIcon from '../components/AppIcon.vue'
import MediaCover from '../components/MediaCover.vue'
import type { FeedCard, FeedTab } from '../api/types'
import { createVboxHttp, getVbox } from '../vbox-client'
import {
  MAX_FEED_PAGES,
  loadFeedEntry,
  loadFeedMore,
  type FeedRequestState,
} from '../services/recommend'
import type { HttpFn } from '../protocol/types'

interface TabDescriptor {
  key: FeedTab
  label: string
  hint: string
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

const TABS: TabDescriptor[] = [
  { key: '16', label: '推荐', hint: '猜你喜欢' },
  { key: '39', label: '真人剧', hint: '真人短剧' },
  { key: '36', label: '漫剧', hint: '漫画短剧' },
]

const vbox = getVbox()

function supports(capability: string): boolean {
  if (!vbox) return false
  try {
    return vbox.supports(capability)
  } catch {
    return false
  }
}

const caps = {
  net: !!vbox && supports('net'),
  crypto: !!vbox && !!vbox.crypto && supports('crypto'),
  media: !!vbox && supports('media.image'),
}

const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null
const feedReady = computed(() => !!http && caps.crypto)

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

const tabStates = reactive<Record<FeedTab, TabState>>({
  '16': newTabState(),
  '39': newTabState(),
  '36': newTabState(),
})
const activeTab = ref<FeedTab>('16')
const activeTabModel = computed({
  get: () => activeTab.value as string,
  set: (value: string | number) => {
    const next = TABS.find((tab) => tab.key === String(value))?.key
    if (next) activeTab.value = next
  },
})

const activeMeta = computed(() => TABS.find((tab) => tab.key === activeTab.value) ?? TABS[0])
const activeState = computed(() => tabStates[activeTab.value])
const showInitialSkeleton = computed(
  () => activeState.value.loading && activeState.value.items.length === 0,
)

const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let disposed = false

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break the feed flow.
  }
}

function friendlyFeedError(error: unknown): string {
  const record = (error || {}) as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED') {
    return '网络请求被宿主拒绝，请确认已授予 net 权限并更新 net 白名单。'
  }
  if (code === 'E_TIMEOUT') return '请求超时，请检查网络后重试。'
  if (code === 'E_NETWORK') return '网络请求失败，请检查网络后重试。'
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  return message || '加载推荐失败，请稍后重试。'
}

async function fetchFirst(tab: FeedTab): Promise<void> {
  const client = http
  if (!client || !caps.crypto) return
  const ui = tabStates[tab]
  const token = ++ui.token
  ui.loading = true
  ui.loadingMore = false
  ui.error = ''
  ui.moreError = ''
  ui.hasMore = true
  ui.pages = 0
  ui.loaded = false
  ui.request = null
  ui.items = []
  try {
    const result = await loadFeedEntry(client, tab)
    if (disposed || token !== ui.token) return
    ui.items = result.page.items
    ui.request = result.state
    ui.hasMore = result.page.hasMore
    ui.pages = 1
    ui.loaded = true
  } catch (error) {
    if (disposed || token !== ui.token) return
    ui.error = friendlyFeedError(error)
    ui.loaded = true
  } finally {
    if (!disposed && token === ui.token) ui.loading = false
  }
}

async function loadMore(tab: FeedTab, retry = false): Promise<void> {
  const client = http
  const ui = tabStates[tab]
  if (
    !client ||
    !caps.crypto ||
    ui.loading ||
    ui.loadingMore ||
    !ui.loaded ||
    !ui.request ||
    !ui.hasMore ||
    ui.pages >= MAX_FEED_PAGES ||
    (ui.moreError && !retry)
  ) {
    return
  }
  const token = ui.token
  ui.loadingMore = true
  ui.moreError = ''
  try {
    const result = await loadFeedMore(client, tab, ui.request)
    if (disposed || token !== ui.token) return
    const seen = new Set(ui.items.map((item) => item.id))
    for (const item of result.page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      ui.items.push(item)
    }
    ui.request = result.state
    ui.pages += 1
    ui.hasMore = result.page.hasMore && result.page.items.length > 0 && ui.pages < MAX_FEED_PAGES
    if (result.page.items.length === 0) ui.hasMore = false
  } catch (error) {
    if (!disposed && token === ui.token) ui.moreError = friendlyFeedError(error)
  } finally {
    if (!disposed && token === ui.token) ui.loadingMore = false
  }
}

function ensureLoaded(tab: FeedTab): void {
  const ui = tabStates[tab]
  if (!feedReady.value || ui.loaded || ui.loading || ui.error) return
  void fetchFirst(tab)
}

function refreshActive(): void {
  if (!feedReady.value) return
  void fetchFirst(activeTab.value)
}

function openFirstEpisode(card: FeedCard): void {
  if (!card.firstEpisodeVid) {
    toast('该剧集暂无可解析的分集', 'warning')
    return
  }
  if (typeof location !== 'undefined') {
    location.hash = `#/parse?vid=${encodeURIComponent(card.firstEpisodeVid)}&auto=1`
  }
}

async function copySeriesId(card: FeedCard): Promise<void> {
  if (!vbox) return
  try {
    await vbox.ui.copyText(card.id)
    toast('已复制剧集 ID', 'success')
  } catch {
    toast('复制失败，请手动选择 ID 复制', 'warning')
  }
}

function setupObserver(): void {
  if (typeof IntersectionObserver === 'undefined' || !sentinel.value) return
  observer?.disconnect()
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore(activeTab.value)
    },
    { rootMargin: '320px 0px' },
  )
  observer.observe(sentinel.value)
}

watch(activeTab, (tab) => {
  ensureLoaded(tab)
})

onMounted(() => {
  void nextTick(() => {
    if (disposed) return
    setupObserver()
    ensureLoaded(activeTab.value)
  })
})

onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  observer = null
  for (const key of Object.keys(tabStates) as FeedTab[]) {
    tabStates[key].token += 1
  }
})
</script>

<template>
  <section class="feed-page stack" aria-labelledby="feed-heading">
    <header class="feed-hero card">
      <div class="feed-hero-copy">
        <span class="eyebrow">
          <AppIcon name="sparkles" :size="14" />
          红果精选 · {{ activeMeta.hint }}
        </span>
        <h1 id="feed-heading" class="page-title">今天想看点什么？</h1>
        <p class="body-text feed-subtitle">热门短剧实时推荐，选中心仪剧集即可直接解析首集。</p>
      </div>
      <div class="feed-hero-actions">
        <ElButton
          :loading="activeState.loading && activeState.items.length > 0"
          :disabled="!feedReady || activeState.loading"
          @click="refreshActive"
        >
          <AppIcon v-if="!activeState.loading" name="refresh" :size="16" />
          <span>换一批</span>
        </ElButton>
      </div>
    </header>

    <div v-if="!feedReady" class="stack">
      <ElAlert
        v-if="vbox && !caps.net"
        type="warning"
        :closable="false"
        show-icon
        title="当前 VBox 未提供网络能力"
        description="无法请求推荐接口。请确认 VBox 已授予 net 权限并更新到支持应用型插件的版本。"
      />
      <ElAlert
        v-else-if="vbox && !caps.crypto"
        type="warning"
        :closable="false"
        show-icon
        title="缺少签名加密原语"
        description="当前 VBox 未提供 vbox.crypto 能力，无法生成推荐接口签名，请升级 VBox。"
      />
      <ElAlert
        v-else
        type="info"
        :closable="false"
        show-icon
        title="无法加载推荐"
        description="请在 VBox 中打开本插件后重试。"
      />
    </div>

    <template v-else>
      <div class="feed-tabs-wrap">
        <ElTabs v-model="activeTabModel" class="feed-tabs" aria-label="推荐频道">
          <ElTabPane v-for="tab in TABS" :key="tab.key" :name="tab.key" :label="tab.label" />
        </ElTabs>
      </div>

      <div v-if="showInitialSkeleton" class="feed-grid" aria-busy="true" aria-label="正在加载推荐">
        <article v-for="n in 4" :key="n" class="card feed-card feed-card-skeleton">
          <ElSkeleton animated>
            <template #template>
              <div class="feed-skeleton-layout">
                <ElSkeletonItem variant="image" class="feed-skeleton-cover" />
                <div class="feed-skeleton-body">
                  <ElSkeletonItem variant="h3" style="width: 64%" />
                  <ElSkeletonItem variant="text" style="width: 42%" />
                  <ElSkeletonItem variant="text" style="width: 94%" />
                  <ElSkeletonItem variant="text" style="width: 76%" />
                  <div class="feed-skeleton-actions">
                    <ElSkeletonItem variant="button" style="width: 104px" />
                    <ElSkeletonItem variant="button" style="width: 88px" />
                  </div>
                </div>
              </div>
            </template>
          </ElSkeleton>
        </article>
      </div>

      <section v-else-if="activeState.error" class="card state-card" role="alert">
        <ElAlert
          type="error"
          :closable="false"
          show-icon
          title="推荐加载失败"
          :description="activeState.error"
        />
        <div class="state-actions">
          <ElButton type="primary" @click="refreshActive">
            <AppIcon name="refresh" :size="16" />
            <span>重新加载</span>
          </ElButton>
        </div>
      </section>

      <section v-else-if="activeState.loaded && activeState.items.length === 0" class="card state-card">
        <ElEmpty description="暂时没有新的推荐内容">
          <ElButton type="primary" @click="refreshActive">刷新推荐</ElButton>
        </ElEmpty>
      </section>

      <section v-else-if="activeState.items.length" class="feed-grid" aria-live="polite">
        <article v-for="card in activeState.items" :key="card.id" class="card feed-card">
          <button
            class="feed-cover-btn"
            type="button"
            :aria-label="`解析《${card.title}》第 1 集`"
            :disabled="!card.firstEpisodeVid"
            @click="openFirstEpisode(card)"
          >
            <MediaCover :src="card.cover" :alt="`${card.title} 封面`" />
          </button>
          <div class="feed-body">
            <div class="feed-title-row">
              <h2 class="feed-title">{{ card.title }}</h2>
              <ElTag v-if="card.badge" size="small" effect="dark" round class="feed-badge">
                {{ card.badge }}
              </ElTag>
            </div>
            <div v-if="card.tags.length" class="feed-tags">
              <ElTag
                v-for="tag in card.tags.slice(0, 4)"
                :key="tag"
                size="small"
                effect="plain"
                round
                class="feed-tag"
              >
                {{ tag }}
              </ElTag>
            </div>
            <p class="feed-desc">{{ card.description || '暂无简介，点击解析首集即可观看。' }}</p>
            <p class="feed-meta-id">剧集 ID <code class="mono">{{ card.id }}</code></p>
            <div class="feed-actions">
              <ElButton
                type="primary"
                class="feed-action-primary"
                :disabled="!card.firstEpisodeVid"
                @click="openFirstEpisode(card)"
              >
                <AppIcon name="play" :size="15" filled />
                <span>解析首集</span>
              </ElButton>
              <ElButton class="feed-action-copy" @click="copySeriesId(card)">
                <AppIcon name="copy" :size="15" />
                <span>复制 ID</span>
              </ElButton>
            </div>
          </div>
        </article>
      </section>

      <div v-if="activeState.items.length" class="feed-footer">
        <div v-if="activeState.moreError" class="feed-more-error">
          <ElAlert type="warning" :closable="false" show-icon :title="activeState.moreError" />
          <ElButton size="small" @click="loadMore(activeTab, true)">重试加载</ElButton>
        </div>
        <ElButton
          v-else-if="activeState.hasMore"
          class="feed-more-btn"
          :loading="activeState.loadingMore"
          @click="loadMore(activeTab)"
        >
          {{ activeState.loadingMore ? '加载中…' : '加载更多推荐' }}
        </ElButton>
        <p v-else class="meta feed-end">已展示这一轮推荐，点击「换一批」获取新内容。</p>
      </div>

      <div ref="sentinel" class="feed-sentinel" aria-hidden="true"></div>
    </template>
  </section>
</template>
