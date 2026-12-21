<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Category cover wall shown for 真人剧 / 漫剧 tabs.
import { ref } from 'vue'
import AppIcon from '../AppIcon.vue'
import MediaCover from '../MediaCover.vue'
import type { FeedCard } from '../../api/types'

const props = defineProps<{
  items: FeedCard[]
  loading: boolean
  loadingMore: boolean
  loaded: boolean
  error: string
  moreError: string
  hasMore: boolean
}>()

const emit = defineEmits<{
  (e: 'play', item: FeedCard): void
  (e: 'retry'): void
  (e: 'load-more', retry?: boolean): void
}>()

const root = ref<HTMLElement | null>(null)

function onScroll(): void {
  const el = root.value
  if (!el || el.scrollTop + el.clientHeight < el.scrollHeight - 240) return
  if (props.hasMore && !props.loadingMore && !props.moreError) emit('load-more')
}
</script>

<template>
  <section ref="root" class="hg-cover-view" @scroll.passive="onScroll">
    <div v-if="loading && !items.length" class="hg-cover-loading" aria-busy="true">
      <div v-for="n in 8" :key="n" class="hg-cover-skeleton"></div>
    </div>

    <div v-else-if="error && !items.length" class="hg-cover-state" role="alert">
      <AppIcon name="alert" :size="28" />
      <p>{{ error }}</p>
      <button type="button" class="hg-primary-btn" @click="emit('retry')">重试</button>
    </div>

    <div v-else-if="!items.length" class="hg-cover-state">
      <AppIcon name="play" :size="28" />
      <p>该分类暂时没有可展示的短剧</p>
    </div>

    <template v-else>
      <div class="hg-cover-grid">
        <button
          v-for="item in items"
          :key="item.id"
          type="button"
          class="hg-cover-card"
          :aria-label="`播放 ${item.title}`"
          @click="emit('play', item)"
        >
          <div class="hg-cover-poster">
            <MediaCover :src="item.cover" :alt="`${item.title} 封面`" ratio="3 / 4" />
            <span v-if="item.badge" class="hg-cover-badge">{{ item.badge }}</span>
            <span class="hg-cover-play" aria-hidden="true">
              <AppIcon name="play" :size="18" />
            </span>
          </div>
          <strong class="hg-cover-title">{{ item.title || '短剧' }}</strong>
          <span class="hg-cover-meta">
            {{ item.episodeCount > 0 ? `共 ${item.episodeCount} 集` : '短剧' }}
            <template v-if="item.tags?.length"> · {{ item.tags[0] }}</template>
          </span>
        </button>
      </div>

      <div v-if="loadingMore" class="hg-cover-more">加载更多中…</div>
      <div v-else-if="moreError" class="hg-cover-more">
        <span>{{ moreError }}</span>
        <button type="button" class="hg-text-btn" @click="emit('load-more', true)">重试</button>
      </div>
      <div v-else-if="hasMore" class="hg-cover-more">
        <button type="button" class="hg-text-btn" @click="emit('load-more')">加载更多</button>
      </div>
      <p v-else class="hg-cover-end">已展示全部分类短剧</p>
    </template>
  </section>
</template>
