<!-- 插件页宿主弹幕叠加层：由 vbox.danmaku 能力驱动，使用与原生播放器相同的 danmaku 库组件。 -->
<script setup lang="ts">
import { computed } from 'vue'
import DanmakuOverlay from '@/components/DanmakuOverlay.vue'
import { usePlaybackStore } from '@/store/playback'
import type { PluginDanmakuConfig } from '@/types'

const props = defineProps<{
  danmakuId: string
  config: PluginDanmakuConfig
  active: boolean
}>()

const playback = usePlaybackStore()
const state = computed(() => playback.snapshot)
const enabled = computed(
  () =>
    props.active &&
    props.config.enabled &&
    props.config.items.length > 0 &&
    state.value.status !== 'idle' &&
    state.value.status !== 'error',
)
</script>

<template>
  <div class="plugin-danmaku-layer">
    <DanmakuOverlay
      :items="config.items"
      :current-time="state.positionSec"
      :playing="state.status === 'playing' && !state.paused"
      :enabled="enabled"
      :epoch="config.epoch"
      :speed="config.speed"
      :font-size="config.fontSize"
      :opacity="config.opacity"
      :rate="state.rate"
      :area="config.area"
      :font-family="config.fontFamily"
      :font-weight="config.fontWeight"
      :color="config.color"
    />
  </div>
</template>

<style scoped>
.plugin-danmaku-layer {
  position: absolute;
  inset: 60px 0 0 0;
  z-index: 3;
  overflow: hidden;
  pointer-events: none;
}
</style>
