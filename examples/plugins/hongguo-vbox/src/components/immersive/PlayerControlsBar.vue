<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Full-width, single-row video control bar modeled after VBox PlayerControls.
import AppIcon from '../AppIcon.vue'
import type { PlaybackOption } from '../../protocol/types'

defineProps<{
  visible: boolean
  playing: boolean
  hasPrev: boolean
  hasNext: boolean
  hasHandle: boolean
  duration: number
  seekValue: number
  displayTime: string
  totalTime: string
  muted: boolean
  volume: number
  qualityOpen: boolean
  qualityLabel: string
  options: PlaybackOption[]
  currentOption: PlaybackOption | null
  filterOpen: boolean
  filterCount: number
  autoNext: boolean
}>()

const emit = defineEmits<{
  (e: 'hover', active: boolean): void
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'toggle'): void
  (e: 'seek-input', value: number): void
  (e: 'seek-change', value: number): void
  (e: 'mute'): void
  (e: 'volume', value: number): void
  (e: 'toggle-quality'): void
  (e: 'select-quality', option: PlaybackOption): void
  (e: 'toggle-filter'): void
  (e: 'toggle-auto-next'): void
}>()

function onSeekInput(event: Event): void {
  emit('seek-input', Number((event.target as HTMLInputElement).value) || 0)
}

function onSeekChange(event: Event): void {
  emit('seek-change', Number((event.target as HTMLInputElement).value) || 0)
}

function onVolumeInput(event: Event): void {
  emit('volume', Number((event.target as HTMLInputElement).value) || 0)
}
</script>

<template>
  <div
    class="hg-controls"
    :class="{ 'is-open': visible }"
    aria-label="视频播放控件"
    @mouseenter="emit('hover', true)"
    @mouseleave="emit('hover', false)"
  >
    <div class="hg-controls-inner">
      <div class="hg-ctrl-group">
        <button
          type="button"
          class="hg-pc-btn"
          :disabled="!hasPrev"
          aria-label="上一集"
          title="上一集"
          @click="emit('prev')"
        >
          <AppIcon name="skipBack" :size="18" />
        </button>
        <button
          type="button"
          class="hg-pc-btn hg-pc-main"
          :aria-label="playing ? '暂停' : '播放'"
          :title="playing ? '暂停' : '播放'"
          @click="emit('toggle')"
        >
          <AppIcon :name="playing ? 'pause' : 'play'" :size="20" />
        </button>
        <button
          type="button"
          class="hg-pc-btn"
          :disabled="!hasNext"
          aria-label="下一集"
          title="下一集"
          @click="emit('next')"
        >
          <AppIcon name="skipForward" :size="18" />
        </button>
      </div>

      <div class="hg-progress-row">
        <span class="hg-time">{{ displayTime }}</span>
        <input
          class="hg-progress-input"
          type="range"
          min="0"
          :max="Math.max(1, duration || 1)"
          step="0.1"
          :value="seekValue"
          :disabled="!hasHandle || duration <= 0"
          aria-label="播放进度"
          @input="onSeekInput"
          @change="onSeekChange"
        />
        <span class="hg-time">{{ totalTime }}</span>
      </div>

      <div class="hg-ctrl-group hg-ctrl-right">
        <button
          type="button"
          class="hg-pc-btn"
          :class="{ 'is-active': muted }"
          :aria-label="muted ? '取消静音' : '静音'"
          :title="muted ? '取消静音' : '静音'"
          @click="emit('mute')"
        >
          <AppIcon :name="muted ? 'mute' : 'volume'" :size="18" />
        </button>
        <input
          class="hg-volume-input"
          type="range"
          min="0"
          max="100"
          step="1"
          :value="muted ? 0 : volume"
          aria-label="音量"
          @input="onVolumeInput"
        />

        <div class="hg-pop-anchor">
          <button
            type="button"
            class="hg-pc-btn hg-pc-text"
            :class="{ 'is-active': qualityOpen }"
            :disabled="!options.length"
            :aria-expanded="qualityOpen"
            title="清晰度"
            @click="emit('toggle-quality')"
          >
            <AppIcon name="quality" :size="16" />
            <span>{{ qualityLabel }}</span>
          </button>
          <div v-if="qualityOpen" class="hg-quality-menu hg-popover-surface" role="menu">
            <button
              v-for="option in options"
              :key="option.URL"
              type="button"
              class="hg-quality-item"
              :class="{ 'is-active': currentOption?.URL === option.URL }"
              role="menuitem"
              @click="emit('select-quality', option)"
            >
              <AppIcon v-if="currentOption?.URL === option.URL" name="check" :size="14" />
              <span>{{ option.Quality || `${option.Height}P` }}</span>
              <small>{{ option.Width }}×{{ option.Height }} · {{ option.Codec }}</small>
            </button>
          </div>
        </div>

        <button
          type="button"
          class="hg-pc-btn hg-pc-text"
          :class="{ 'is-active': filterOpen || filterCount > 0 }"
          :aria-expanded="filterOpen"
          title="视频滤镜"
          @click="emit('toggle-filter')"
        >
          <AppIcon name="filter" :size="16" />
          <span>滤镜{{ filterCount ? `(${filterCount})` : '' }}</span>
        </button>

        <button
          type="button"
          class="hg-pc-btn hg-pc-text"
          :class="{ 'is-active': autoNext }"
          :aria-pressed="autoNext"
          title="自动连播"
          @click="emit('toggle-auto-next')"
        >
          <AppIcon name="repeat" :size="16" />
          <span>连播{{ autoNext ? '开' : '关' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
