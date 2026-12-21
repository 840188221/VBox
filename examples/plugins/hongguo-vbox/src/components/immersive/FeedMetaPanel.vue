<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Compact bottom-left drama metadata without repeated counters.
defineProps<{
  title: string
  description: string
  tags: string[]
  episodeNumber: number
}>()
</script>

<template>
  <div class="hg-meta-area">
    <div class="hg-meta-info">
      <h1 class="hg-title">{{ title }}</h1>
      <p class="hg-desc">{{ description }}</p>
      <div v-if="tags.length || episodeNumber > 0" class="hg-tags">
        <span v-if="episodeNumber > 0" class="hg-episode-tag">第{{ episodeNumber }}集</span>
        <span v-for="tag in tags" :key="tag">{{ tag }}</span>
      </div>
    </div>
  </div>
</template>
