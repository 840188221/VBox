<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Compact translucent interaction rail on the right edge of the feed.
import AppIcon from '../AppIcon.vue'

defineProps<{
  liked: boolean
  favorited: boolean
  muted: boolean
  likeBusy?: boolean
  favoriteBusy?: boolean
}>()

const emit = defineEmits<{
  (e: 'like'): void
  (e: 'favorite'): void
  (e: 'comment'): void
  (e: 'mute'): void
}>()
</script>

<template>
  <aside class="hg-action-rail" aria-label="互动操作">
    <button
      type="button"
      class="hg-rail-btn"
      :class="{ 'is-active': liked }"
      :disabled="likeBusy"
      :aria-label="liked ? '取消点赞' : '点赞'"
      @click="emit('like')"
    >
      <span class="hg-rail-icon"><AppIcon name="heart" :size="20" /></span>
      <span class="hg-rail-label">点赞</span>
    </button>

    <button
      type="button"
      class="hg-rail-btn"
      :class="{ 'is-active': favorited }"
      :disabled="favoriteBusy"
      :aria-label="favorited ? '取消收藏' : '收藏'"
      @click="emit('favorite')"
    >
      <span class="hg-rail-icon"><AppIcon name="bookmark" :size="19" /></span>
      <span class="hg-rail-label">收藏</span>
    </button>

    <button type="button" class="hg-rail-btn" aria-label="评论" @click="emit('comment')">
      <span class="hg-rail-icon"><AppIcon name="message" :size="19" /></span>
      <span class="hg-rail-label">评论</span>
    </button>

    <button
      type="button"
      class="hg-rail-btn"
      :class="{ 'is-muted': muted }"
      :aria-label="muted ? '取消静音' : '静音'"
      @click="emit('mute')"
    >
      <span class="hg-rail-icon">
        <AppIcon :name="muted ? 'mute' : 'volume'" :size="19" />
      </span>
      <span class="hg-rail-label">{{ muted ? '已静音' : '声音' }}</span>
    </button>
  </aside>
</template>
