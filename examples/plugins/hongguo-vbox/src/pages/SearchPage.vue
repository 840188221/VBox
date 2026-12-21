<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Search page (M2): official App search with signed requests, unsigned web
// fallback, skeleton/empty/error states and incremental result pages.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElButton, ElEmpty, ElInput, ElTag } from 'element-plus'
import AppIcon from '../components/AppIcon.vue'
import MediaCover from '../components/MediaCover.vue'
import type { SearchItem } from '../api/types'
import { formatCount } from '../format'
import { friendlyServiceError } from '../services/app-response'
import { loadSearchPage, type SearchState } from '../services/search'
import { createVboxHttp, getVbox } from '../vbox-client'
import type { HttpFn } from '../protocol/types'

const props = withDefaults(
  defineProps<{
    initialQuery?: string
    requestKey?: string
  }>(),
  { initialQuery: '', requestKey: '' },
)

const EXAMPLE_KEYWORDS = ['重生', '逆袭', '都市']
const MAX_QUERY_LENGTH = 200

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
}
const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null
const ready = computed(() => !!http && caps.crypto)

const query = ref(props.initialQuery.trim())
const activeQuery = ref('')
const items = ref<SearchItem[]>([])
const state = ref<SearchState | null>(null)
const hasMore = ref(false)
const loading = ref(false)
const loadingMore = ref(false)
const loaded = ref(false)
const error = ref('')
const moreError = ref('')
const formError = ref('')

const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let disposed = false
let requestToken = 0
let lastAutoKey = ''

function resetResults(): void {
  requestToken += 1
  items.value = []
  state.value = null
  hasMore.value = false
  loading.value = false
  loadingMore.value = false
  loaded.value = false
  error.value = ''
  moreError.value = ''
  activeQuery.value = ''
}

async function runSearch(keyword: string): Promise<void> {
  const client = http
  if (!client || !caps.crypto) return
  const text = keyword.trim()
  if (!text) return
  const token = ++requestToken
  activeQuery.value = text
  query.value = text
  items.value = []
  state.value = null
  hasMore.value = false
  loading.value = true
  loadingMore.value = false
  loaded.value = false
  error.value = ''
  moreError.value = ''
  formError.value = ''
  try {
    const result = await loadSearchPage(client, text, undefined, Date.now())
    if (disposed || token !== requestToken) return
    items.value = result.page.items
    state.value = result.state
    hasMore.value = result.page.hasMore
    loaded.value = true
  } catch (failure) {
    if (disposed || token !== requestToken) return
    error.value = friendlyServiceError(failure, '搜索失败，请稍后重试。')
    loaded.value = true
  } finally {
    if (!disposed && token === requestToken) loading.value = false
  }
}

async function loadMore(retry = false): Promise<void> {
  const client = http
  if (
    !client ||
    !caps.crypto ||
    loading.value ||
    loadingMore.value ||
    !loaded.value ||
    !state.value ||
    !hasMore.value ||
    error.value ||
    (moreError.value && !retry)
  ) {
    return
  }
  const token = requestToken
  loadingMore.value = true
  moreError.value = ''
  try {
    const result = await loadSearchPage(client, activeQuery.value, state.value, Date.now())
    if (disposed || token !== requestToken) return
    const seen = new Set(items.value.map((item) => item.id))
    for (const item of result.page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.value.push(item)
    }
    state.value = result.state
    hasMore.value = result.page.hasMore
  } catch (failure) {
    if (!disposed && token === requestToken) {
      moreError.value = friendlyServiceError(failure, '加载更多失败，请稍后重试。')
    }
  } finally {
    if (!disposed && token === requestToken) loadingMore.value = false
  }
}

function submitSearch(): void {
  const keyword = query.value.trim()
  formError.value = ''
  if (!keyword) {
    formError.value = '请输入搜索关键词。'
    return
  }
  if (keyword.length > MAX_QUERY_LENGTH) {
    formError.value = `搜索关键词过长（最多 ${MAX_QUERY_LENGTH} 字）。`
    return
  }
  if (!ready.value) {
    formError.value = '当前 VBox 缺少网络或加密能力，无法搜索。'
    return
  }
  const target = `#/search?q=${encodeURIComponent(keyword)}`
  if (typeof location !== 'undefined' && location.hash !== target) {
    location.hash = target
    return
  }
  void runSearch(keyword)
}

function useExample(keyword: string): void {
  query.value = keyword
  submitSearch()
}

function onClear(): void {
  formError.value = ''
  resetResults()
  if (typeof location !== 'undefined' && location.hash.startsWith('#/search?')) {
    location.hash = '#/search'
  }
}

function clearKeyword(): void {
  query.value = ''
  onClear()
}

function clearFormError(): void {
  if (formError.value) formError.value = ''
}

function openPlay(item: SearchItem): void {
  if (typeof location === 'undefined') return
  location.hash = `#/home?play=${encodeURIComponent(item.id)}`
}

function tagsOf(item: SearchItem): string[] {
  const tags: string[] = []
  const push = (value: string): void => {
    const text = value.trim()
    if (text && !tags.includes(text)) tags.push(text)
  }
  for (const tag of item.tags.slice(0, 3)) push(tag)
  if (item.hot) push(item.hot)
  if (item.copyright) push(item.copyright)
  if (item.score) push(`评分 ${item.score}`)
  return tags.slice(0, 5)
}

function setupObserver(): void {
  if (typeof IntersectionObserver === 'undefined' || !sentinel.value) return
  observer?.disconnect()
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore()
    },
    { rootMargin: '320px 0px' },
  )
  observer.observe(sentinel.value)
}

function applyInitialQuery(): void {
  const next = props.initialQuery.trim()
  const key = `${props.requestKey}|${next}`
  if (key === lastAutoKey) return
  lastAutoKey = key
  query.value = next
  formError.value = ''
  if (!next) {
    resetResults()
    return
  }
  if (ready.value) void runSearch(next)
}

watch(
  () => [props.initialQuery, props.requestKey] as const,
  () => {
    applyInitialQuery()
  },
)

onMounted(() => {
  void nextTick(() => {
    if (disposed) return
    setupObserver()
    applyInitialQuery()
  })
})

onBeforeUnmount(() => {
  disposed = true
  requestToken += 1
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <section class="search-page stack hg-search-page" aria-labelledby="search-heading">
    <header class="search-hero card">
      <div class="hg-search-hero-head">
        <span class="eyebrow">
          <AppIcon name="search" :size="14" />
          搜索短剧
        </span>
        <h1 id="search-heading" class="page-title">想看什么短剧？</h1>
        <p class="meta">输入剧名、题材或演员，点击结果直接进入全屏播放。</p>
      </div>
      <form class="search-form" role="search" novalidate @submit.prevent="submitSearch">
        <ElInput
          v-model="query"
          class="hg-el-input search-input"
          :maxlength="MAX_QUERY_LENGTH"
          clearable
          placeholder="搜索短剧名称、题材或演员"
          aria-label="搜索短剧"
          @input="clearFormError"
          @clear="onClear"
        >
          <template #prefix>
            <AppIcon name="search" :size="16" />
          </template>
        </ElInput>
        <ElButton
          type="primary"
          native-type="submit"
          class="search-submit"
          :loading="loading"
          :disabled="!ready"
        >
          搜索
        </ElButton>
      </form>
      <p v-if="formError" class="form-error" role="alert">{{ formError }}</p>
      <div class="search-examples">
        <span class="meta">试试：</span>
        <ElButton
          v-for="word in EXAMPLE_KEYWORDS"
          :key="word"
          size="small"
          :disabled="!ready || loading"
          @click="useExample(word)"
        >
          {{ word }}
        </ElButton>
      </div>
    </header>

    <div v-if="!ready" class="card state-card">
      <p class="body-text">当前 VBox 缺少网络或加密原语能力，无法搜索短剧。</p>
    </div>

    <template v-else>
      <div v-if="loading" class="hg-search-list" aria-busy="true" aria-label="正在搜索">
        <div v-for="n in 3" :key="n" class="card hg-search-card hg-search-skeleton">
          <div class="hg-search-cover hg-skeleton-block"></div>
          <div class="hg-search-body">
            <div class="hg-skeleton-line is-title"></div>
            <div class="hg-skeleton-line is-short"></div>
            <div class="hg-skeleton-line"></div>
          </div>
        </div>
      </div>

      <section v-else-if="error" class="card state-card" role="alert">
        <p class="form-error">{{ error }}</p>
        <div class="state-actions">
          <ElButton type="primary" @click="runSearch(activeQuery || query)">重试</ElButton>
        </div>
      </section>

      <section v-else-if="loaded && !items.length" class="card state-card">
        <ElEmpty :description="`没有找到「${activeQuery}」相关的短剧`">
          <ElButton @click="clearKeyword">清空关键词</ElButton>
        </ElEmpty>
      </section>

      <section v-else-if="items.length" class="hg-search-list" aria-live="polite">
        <button
          v-for="item in items"
          :key="item.id"
          type="button"
          class="card hg-search-card"
          :aria-label="`播放 ${item.title}`"
          @click="openPlay(item)"
        >
          <div class="hg-search-cover">
            <MediaCover :src="item.cover" :alt="`${item.title} 封面`" ratio="3 / 4" />
            <span class="hg-cover-play" aria-hidden="true"><AppIcon name="play" :size="16" filled /></span>
          </div>
          <div class="hg-search-body">
            <div class="hg-search-title-row">
              <h2>{{ item.title }}</h2>
              <ElTag v-if="item.badge" size="small" effect="dark" round>{{ item.badge }}</ElTag>
            </div>
            <div v-if="tagsOf(item).length" class="hg-search-tags">
              <span v-for="tag in tagsOf(item)" :key="tag">{{ tag }}</span>
            </div>
            <p class="hg-search-desc">{{ item.description || '暂无简介，点击直接播放' }}</p>
            <div class="hg-search-foot">
              <span v-if="item.episodeCount > 0">共 {{ item.episodeCount }} 集</span>
              <span v-if="item.playCount > 0">· 播放 {{ formatCount(item.playCount) }}</span>
              <span class="hg-search-play">立即播放 <AppIcon name="arrowRight" :size="14" /></span>
            </div>
          </div>
        </button>
      </section>

      <section v-else class="card state-card hg-search-intro">
        <span class="hg-no-host-mark" aria-hidden="true">
          <AppIcon name="search" :size="24" />
        </span>
        <h2 class="section-title">搜索你想看的短剧</h2>
        <p class="body-text">输入关键词后，点击任意搜索结果即可直接进入沉浸式全屏播放。</p>
      </section>

      <div v-if="items.length" class="feed-footer">
        <div v-if="moreError" class="feed-more-error">
          <p class="form-error">{{ moreError }}</p>
          <ElButton size="small" @click="loadMore(true)">重试加载</ElButton>
        </div>
        <ElButton
          v-else-if="hasMore"
          class="feed-more-btn"
          :loading="loadingMore"
          @click="loadMore()"
        >
          {{ loadingMore ? '加载中…' : '加载更多' }}
        </ElButton>
        <p v-else class="meta feed-end">已展示全部结果</p>
      </div>

      <div ref="sentinel" class="feed-sentinel" aria-hidden="true"></div>
    </template>
  </section>
</template>
