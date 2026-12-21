<!-- 弹幕叠加层：由 weizhenye/Danmaku (MIT) 驱动，宿主原生播放器与插件页共用。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Danmaku from 'danmaku'
import type { DanmakuOverlayItem } from '@/types'

const props = withDefaults(
  defineProps<{
    items: DanmakuOverlayItem[]
    currentTime: number
    playing: boolean
    enabled: boolean
    /** 切换剧集/清空时递增，重置游标与舞台 */
    epoch?: number
    speed?: number
    fontSize?: number
    opacity?: number
  }>(),
  { epoch: 0, speed: 150, fontSize: 16, opacity: 1 },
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
  props.items.slice().sort((a, b) => a.timeMs - b.timeMs || (a.id || '').localeCompare(b.id || '')),
)

function keyOf(item: DanmakuOverlayItem): string {
  return item.id || `${item.timeMs}:${item.text}`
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
    if (list[mid].timeMs < targetMs) low = mid + 1
    else high = mid
  }
  return low
}

function normalizeMode(mode: DanmakuOverlayItem['mode']): 'rtl' | 'ltr' | 'top' | 'bottom' {
  return mode === 'ltr' || mode === 'top' || mode === 'bottom' ? mode : 'rtl'
}

function emitItem(item: DanmakuOverlayItem): void {
  if (!engine) return
  const fontSize = Math.max(8, Math.min(64, Number(item.fontSize) || props.fontSize))
  engine.emit({
    text: item.text,
    mode: normalizeMode(item.mode),
    style: {
      color: item.color || 'rgba(255, 255, 255, 0.88)',
      fontSize: `${fontSize}px`,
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
  while (cursor < list.length && list[cursor].timeMs / 1000 <= current) {
    const item = list[cursor]
    cursor += 1
    const key = keyOf(item)
    if (sent.has(key)) continue
    sent.add(key)
    if (current - item.timeMs / 1000 < 8) emitItem(item)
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
    if (item.timeMs / 1000 > current + 0.2) break
    const key = keyOf(item)
    if (sent.has(key)) continue
    sent.add(key)
    if (current - item.timeMs / 1000 < 8) emitItem(item)
  }
})

watch(
  () => props.speed,
  (speed) => {
    if (!engine) return
    try {
      engine.speed = Math.max(30, Number(speed) || 150)
    } catch {
      // 更新速度失败不影响已有弹幕
    }
  },
)

onMounted(() => {
  if (!host.value) return
  engine = new Danmaku({
    container: host.value,
    engine: 'dom',
    speed: Math.max(30, Number(props.speed) || 150),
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
  <div
    ref="host"
    class="vbox-danmaku-layer"
    :style="{ opacity: enabled ? opacity : 0 }"
    aria-hidden="true"
  ></div>
</template>

<style scoped>
.vbox-danmaku-layer {
  position: absolute;
  inset: 0;
  z-index: 2;
  overflow: hidden;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
</style>
