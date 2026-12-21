<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Episode picker for the immersive player. Layout follows the existing VBox
// episode grid (highlighted active chip, auto scroll into view).
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import type { Episode } from '../api/types'

const props = defineProps<{
  open: boolean
  episodes: Episode[]
  activeIndex: number
  seriesTitle?: string
  episodeCount?: number
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', index: number): void
}>()

const gridRef = ref<HTMLElement | null>(null)

function episodeNumber(episode: Episode, index: number): number {
  return episode.index > 0 ? episode.index : index + 1
}

function scrollActive(): void {
  const root = gridRef.value
  if (!root || props.activeIndex < 0) return
  const target = root.querySelectorAll<HTMLElement>('.hg-ep-chip')[props.activeIndex]
  if (!target || typeof target.scrollIntoView !== 'function') return
  try {
    target.scrollIntoView({ block: 'nearest' })
  } catch {
    // jsdom / older engines may not implement scrollIntoView options.
  }
}

watch(
  () => [props.open, props.activeIndex, props.episodes.length] as const,
  () => {
    if (props.open) void nextTick(scrollActive)
  },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (typeof window === 'undefined') return
    if (open) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
  },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <template v-if="open">
    <div class="hg-panel-backdrop" @click="emit('close')"></div>
    <section class="hg-episode-sheet" role="dialog" aria-modal="true" aria-label="选集">
      <header class="hg-sheet-head">
        <div class="hg-sheet-title">
          <AppIcon name="list" :size="16" />
          <span>选集</span>
          <small v-if="episodes.length">
            第 {{ activeIndex >= 0 ? episodeNumber(episodes[activeIndex] || episodes[0], activeIndex) : 1 }} 集
            / 共 {{ episodeCount || episodes.length }} 集
          </small>
        </div>
        <button type="button" class="hg-icon-btn" aria-label="关闭选集" @click="emit('close')">
          <AppIcon name="close" :size="16" />
        </button>
      </header>
      <p v-if="seriesTitle" class="hg-sheet-sub">{{ seriesTitle }}</p>
      <div v-if="episodes.length" ref="gridRef" class="hg-episode-grid" role="list">
        <button
          v-for="(episode, index) in episodes"
          :key="episode.vid || index"
          type="button"
          class="hg-ep-chip"
          :class="{ 'is-active': index === activeIndex }"
          :aria-pressed="index === activeIndex"
          :title="episode.title || `第${episodeNumber(episode, index)}集`"
          @click="emit('select', index)"
        >
          <span>{{ episodeNumber(episode, index) }}</span>
          <small>{{ episode.title && !/^第\s*\d+\s*集$/.test(episode.title) ? episode.title : '集' }}</small>
        </button>
      </div>
      <div v-else class="hg-panel-empty">该短剧暂无分集信息</div>
    </section>
  </template>
</template>
