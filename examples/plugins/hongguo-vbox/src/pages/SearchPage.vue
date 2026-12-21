<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Search page (M2): official App search with signed requests, unsigned web
// fallback, skeleton/empty/error states and incremental result pages.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElInput,
  ElSkeleton,
  ElSkeletonItem,
  ElTag,
} from 'element-plus'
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

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break the search flow.
  }
}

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

function openDetail(item: SearchItem): void {
  if (typeof location === 'undefined') return
  const vid = item.vid ? `&vid=${encodeURIComponent(item.vid)}` : ''
  location.hash = `#/detail?id=${encodeURIComponent(item.id)}${vid}`
}

function parseFirst(item: SearchItem): void {
  if (!item.vid || typeof location === 'undefined') return
  location.hash = `#/parse?vid=${encodeURIComponent(item.vid)}&auto=1`
}

async function copySeriesId(item: SearchItem): Promise<void> {
  if (!vbox) return
  try {
    await vbox.ui.copyText(item.id)
    toast('已复制剧集 ID', 'success')
  } catch {
    toast('复制失败，请手动选择 ID 复制', 'warning')
  }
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
  <section class="search-page stack" aria-labelledby="search-heading">
    <header class="search-hero card">
      <span class="eyebrow">
        <AppIcon name="search" :size="14" />
        发现好剧
      </span>
      <h1 id="search-heading" class="page-title">搜索短剧</h1>
      <p class="body-text feed-subtitle">按剧名查找短剧、漫剧，查看剧集详情，或直接解析首集播放。</p>
      <form class="search-form" role="search" novalidate @submit.prevent="submitSearch">
        <ElInput
          v-model="query"
          class="hg-el-input search-input"
          :maxlength="MAX_QUERY_LENGTH"
          clearable
          placeholder="输入剧名，例如：重生 / 逆袭"
          aria-label="搜索剧名"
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
        <span class="meta">试试关键词：</span>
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

    <div v-if="!ready" class="stack">
      <ElAlert
        v-if="vbox && !caps.net"
        type="warning"
        :closable="false"
        show-icon
        title="当前 VBox 未提供网络能力"
        description="无法请求搜索接口。请确认已授予 net 权限并更新到支持应用型插件的 VBox 版本。"
      />
      <ElAlert
        v-else-if="vbox && !caps.crypto"
        type="warning"
        :closable="false"
        show-icon
        title="缺少签名加密原语"
        description="当前 VBox 未提供 vbox.crypto 能力，无法生成搜索接口签名，请升级 VBox。"
      />
      <ElAlert
        v-else
        type="info"
        :closable="false"
        show-icon
        title="无法搜索"
        description="请在 VBox 中打开本插件后重试。"
      />
    </div>

    <template v-else>
      <div v-if="loading" class="search-grid" aria-busy="true" aria-label="正在搜索">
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

      <section v-else-if="error" class="card state-card" role="alert">
        <ElAlert
          type="error"
          :closable="false"
          show-icon
          title="搜索失败"
          :description="error"
        />
        <div class="state-actions">
          <ElButton type="primary" @click="runSearch(activeQuery || query)">
            <AppIcon name="refresh" :size="16" />
            <span>重试</span>
          </ElButton>
        </div>
      </section>

      <section
        v-else-if="loaded && !items.length"
        class="card state-card"
        aria-live="polite"
      >
        <ElEmpty :description="`没有找到与「${activeQuery}」相关的短剧`">
          <ElButton @click="clearKeyword">清除关键词</ElButton>
        </ElEmpty>
      </section>

      <section v-else-if="items.length" class="search-grid" aria-live="polite">
        <article v-for="item in items" :key="item.id" class="card search-card">
          <div class="search-cover">
            <MediaCover :src="item.cover" :alt="`${item.title} 封面`" />
          </div>
          <div class="search-body">
            <div class="search-title-row">
              <h2 class="search-title">{{ item.title }}</h2>
              <ElTag v-if="item.badge" size="small" effect="dark" round class="feed-badge">
                {{ item.badge }}
              </ElTag>
            </div>
            <div v-if="tagsOf(item).length" class="feed-tags">
              <ElTag
                v-for="tag in tagsOf(item)"
                :key="tag"
                size="small"
                effect="plain"
                round
                class="feed-tag"
              >
                {{ tag }}
              </ElTag>
            </div>
            <p class="search-desc">{{ item.description || '暂无简介，进入详情查看剧集信息。' }}</p>
            <p class="feed-meta-id">
              剧集 ID <code class="mono">{{ item.id }}</code>
              <template v-if="item.playCount > 0"> · 播放 {{ formatCount(item.playCount) }}</template>
            </p>
            <div class="search-actions">
              <ElButton type="primary" class="search-action-primary" @click="openDetail(item)">
                <AppIcon name="arrowRight" :size="15" />
                <span>查看详情</span>
              </ElButton>
              <ElButton :disabled="!item.vid" @click="parseFirst(item)">
                <AppIcon name="play" :size="15" filled />
                <span>解析首集</span>
              </ElButton>
              <ElButton @click="copySeriesId(item)">
                <AppIcon name="copy" :size="15" />
                <span>复制 ID</span>
              </ElButton>
            </div>
          </div>
        </article>
      </section>

      <section v-else class="card state-card search-intro-card">
        <span class="placeholder-mark" aria-hidden="true">
          <AppIcon name="search" :size="26" />
        </span>
        <h2 class="section-title">输入剧名开始搜索</h2>
        <p class="body-text">
          搜索接口按综合结果返回短剧与漫剧。选择「查看详情」可浏览剧集与选集播放，选择「解析首集」可直接获取清晰度并播放。
        </p>
        <ul class="tips">
          <li>支持输入 1–200 个字符的剧名关键词。</li>
          <li>列表按页加载，滚动到底部或点击「加载更多」继续浏览。</li>
          <li>搜索由匿名设备身份发起，不需要登录，也不会读取 Cookie。</li>
        </ul>
      </section>

      <div v-if="items.length" class="feed-footer">
        <div v-if="moreError" class="feed-more-error">
          <ElAlert type="warning" :closable="false" show-icon :title="moreError" />
          <ElButton size="small" @click="loadMore(true)">重试加载</ElButton>
        </div>
        <ElButton
          v-else-if="hasMore"
          class="feed-more-btn"
          :loading="loadingMore"
          @click="loadMore()"
        >
          {{ loadingMore ? '加载中…' : '加载更多结果' }}
        </ElButton>
        <p v-else class="meta feed-end">已展示全部搜索结果，换个关键词试试吧。</p>
      </div>

      <div ref="sentinel" class="feed-sentinel" aria-hidden="true"></div>
    </template>
  </section>
</template>
