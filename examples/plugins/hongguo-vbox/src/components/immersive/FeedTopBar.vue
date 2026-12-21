<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Top overlay for the immersive home: icon-only search / mine and plain-text tabs.
import AppIcon from '../AppIcon.vue'
import type { FeedTab } from '../../api/types'

defineProps<{
  activeTab: FeedTab
  tabs: Array<{ key: FeedTab; label: string }>
}>()

const emit = defineEmits<{
  (e: 'select', tab: FeedTab): void
  (e: 'search'): void
  (e: 'mine'): void
}>()
</script>

<template>
  <header class="hg-topbar">
    <button
      type="button"
      class="hg-top-icon-btn hg-search-btn"
      aria-label="搜索短剧"
      title="搜索"
      @click="emit('search')"
    >
      <AppIcon name="search" :size="20" />
    </button>

    <nav class="hg-tabs" role="tablist" aria-label="视频分类">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="hg-tab"
        :class="{ 'is-active': activeTab === tab.key }"
        :aria-selected="activeTab === tab.key"
        @click="emit('select', tab.key)"
      >
        {{ tab.label }}
      </button>
    </nav>

    <button
      type="button"
      class="hg-top-icon-btn hg-mine-btn"
      aria-label="我的"
      title="我的"
      @click="emit('mine')"
    >
      <AppIcon name="user" :size="20" />
    </button>
  </header>
</template>
