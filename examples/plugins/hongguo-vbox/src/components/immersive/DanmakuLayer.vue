<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Danmaku renderer backed by weizhenye/Danmaku (MIT). Comments are emitted
// against an interpolated playback clock so mpv progress events stay smooth.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Danmaku from 'danmaku'
import type { DanmakuItem } from '../../api/types'

const props = withDefaults(
  defineProps<{
    items: DanmakuItem[]
    currentTime: number
    playing: boolean
    enabled?: boolean
    epoch: number
  }>(),
  { enabled: true },
)

const host = ref<HTMLElement | null>(null)
let engine: Danmaku | null = null
let rafId = 0
let resizeObserver: ResizeObserver | null = null
let clockBase = 0
let clockAt = 0
let cursor = 0
const sent = new Set<string>()

const sorted = computed(() =>
  props.items.slice().sort((a, b) => a.offsetMs - b.offsetMs),
)

function keyOf(item: DanmakuItem): string {
  return item.id || `${item.offsetMs}:${item.text}`
}

function nowSec(): number {
  return performance.now() / 1000
}

function clearStage(resetCursor = true): void {
  engine?.clear()
  sent.clear()
  if (resetCursor) cursor = 0
}

function resetClock(): void {
  clockBase = Math.max(0, props.currentTime || 0)
  clockAt = nowSec()
}

function lowerBound(targetMs: number): number {
  const list = sorted.value
  let low = 0
  let high = list.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (list[mid].offsetMs < targetMs) low = mid + 1
    else high = mid
  }
  return low
}

function emitItem(item: DanmakuItem): void {
  if (!engine) return
  engine.emit({
    text: item.text,
    mode: 'rtl',
    style: {
      color: 'rgba(255, 255, 255, 0.86)',
      fontSize: '16px',
      fontWeight: '600',
      lineHeight: '1.4',
      fontFamily: 'inherit',
      pointerEvents: 'none',
      textShadow: '0 1px 4px rgba(0, 0, 0, 0.72)',
    },
  })
}

function tick(): void {
  rafId = requestAnimationFrame(tick)
  if (!engine || !props.playing || !props.enabled) return
  const elapsed = Math.max(0, nowSec() - clockAt)
  const current = clockBase + elapsed
  const list = sorted.value
  while (cursor < list.length && list[cursor].offsetMs / 1000 <= current) {
    const item = list[cursor]
    cursor += 1
    const key = keyOf(item)
    if (sent.has(key)) continue
    sent.add(key)
    if (current - item.offsetMs / 1000 < 8) emitItem(item)
  }
}

function onResize(): void {
  engine?.resize()
}

watch(
  () => props.epoch,
  () => {
    clearStage(true)
    resetClock()
  },
)

watch(
  () => props.currentTime,
  (time) => {
    const predicted = props.playing ? clockBase + Math.max(0, nowSec() - clockAt) : clockBase
    if (Math.abs(time - predicted) > 1.5 && Math.abs(time - clockBase) > 1.5) {
      // Treat large jumps (initial progress after buffering or an explicit
      // seek) as a discontinuity. Keep only comments that could still be on
      // screen (within the 8s travel window) instead of skipping everything
      // due between the previous clock and the jump target.
      clearStage(false)
      cursor = lowerBound(Math.max(0, time * 1000 - 8000))
    }
    clockBase = Math.max(0, time)
    clockAt = nowSec()
  },
)

watch(
  () => props.playing,
  (playing) => {
    if (!playing) clearStage(false)
    clockBase = Math.max(0, props.currentTime || 0)
    clockAt = nowSec()
  },
)

watch(
  () => props.enabled,
  (enabled) => {
    if (!enabled) clearStage(false)
    clockBase = Math.max(0, props.currentTime || 0)
    clockAt = nowSec()
  },
)

watch(sorted, (list) => {
  if (!engine || !props.playing || !props.enabled) return
  const current = props.currentTime || 0
  for (const item of list) {
    if (item.offsetMs / 1000 > current + 0.2) break
    const key = keyOf(item)
    if (sent.has(key)) continue
    sent.add(key)
    if (current - item.offsetMs / 1000 < 8) emitItem(item)
  }
})

onMounted(() => {
  if (!host.value) return
  engine = new Danmaku({
    container: host.value,
    engine: 'dom',
    speed: 150,
  })
  resetClock()
  rafId = requestAnimationFrame(tick)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(host.value)
  }
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', onResize)
  engine?.destroy()
  engine = null
})
</script>

<template>
  <div ref="host" class="hg-danmaku-layer" aria-hidden="true"></div>
</template>
