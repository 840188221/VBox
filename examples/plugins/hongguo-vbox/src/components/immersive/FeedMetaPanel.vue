<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Bottom-left drama information and episode selector row above the control bar.
import AppIcon from '../AppIcon.vue'

defineProps<{
  title: string
  description: string
  tags: string[]
  badge: string
  episodeCount: number
  episodeLabel: string
  playStateLabel: string
  playState: VBoxPlaybackState
  hasDetail: boolean
  detailLoading: boolean
}>()

const emit = defineEmits<{
  (e: 'open-episodes'): void
}>()
</script>

<template>
  <div class="hg-meta-area">
    <div class="hg-meta-info">
      <span v-if="badge" class="hg-badge">{{ badge }}</span>
      <h1 class="hg-title">{{ title }}</h1>
      <p class="hg-desc">{{ description }}</p>
      <div v-if="tags.length || episodeCount > 0" class="hg-tags">
        <span v-for="tag in tags" :key="tag">{{ tag }}</span>
        <span v-if="episodeCount > 0">共 {{ episodeCount }} 集</span>
      </div>
    </div>

    <div class="hg-episode-row">
      <button
        type="button"
        class="hg-episode-trigger"
        :disabled="!hasDetail && !detailLoading"
        :aria-expanded="false"
        aria-label="打开选集"
        @click="emit('open-episodes')"
      >
        <AppIcon name="list" :size="14" />
        <span>选集 · {{ hasDetail ? episodeLabel : '加载中…' }}</span>
        <AppIcon name="arrowRight" :size="12" />
      </button>
      <span class="hg-play-state">
        <i class="hg-state-dot" :class="`is-${playState}`"></i>{{ playStateLabel }}
      </span>
    </div>
  </div>
</template>
