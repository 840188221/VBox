<!-- 应用插件宿主控制条：渲染 VBox 原版 PlayerControls，宿主直接处理原生播放命令，
     插件相关操作通过 emit('action') 交回插件页转发给 SDK。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import PlayerControls from '@/components/PlayerControls.vue'
import * as api from '@/api'
import { usePlaybackStore } from '@/store/playback'
import type {
  Episode,
  PluginInfo,
  PluginPlayerControlsAction,
  PluginPlayerControlsConfig,
} from '@/types'

const props = defineProps<{
  controlsId: string
  config: PluginPlayerControlsConfig
  /** 只有内嵌原生播放处于活动状态时才显示控制条 */
  active: boolean
  fullscreen: boolean
  /** 由插件 iframe 内用户操作触发的活动信号 */
  activityTick?: number
}>()

const emit = defineEmits<{
  (e: 'action', action: PluginPlayerControlsAction): void
}>()

const playback = usePlaybackStore()
const state = computed(() => playback.snapshot)
const status = computed(() => state.value.status)

/* ---------------- 显隐：与 VBox PlayerChrome 一致的自动隐藏 ---------------- */

const panelOpen = ref(false)
const show = ref(true)
let hideTimer: number | undefined
let disposed = false

function clearHideTimer(): void {
  if (hideTimer !== undefined) {
    window.clearTimeout(hideTimer)
    hideTimer = undefined
  }
}

const hidden = computed(() => Boolean(props.config.hidden))

function scheduleHide(): void {
  clearHideTimer()
  if (disposed || hidden.value || panelOpen.value || status.value !== 'playing') return
  hideTimer = window.setTimeout(() => {
    hideTimer = undefined
    show.value = false
  }, 2800)
}

function noticeActivity(): void {
  if (disposed || hidden.value || !props.active) return
  show.value = true
  scheduleHide()
}

watch(
  () => props.activityTick,
  () => noticeActivity(),
)

watch(
  [status, panelOpen, hidden, () => props.active],
  ([nextStatus, nextPanelOpen, nextHidden, nextActive]) => {
    clearHideTimer()
    if (disposed || !nextActive || nextHidden) return
    show.value = true
    if (nextStatus === 'playing' && !nextPanelOpen) scheduleHide()
  },
  { immediate: true },
)

const visible = computed(() => {
  if (!props.active || hidden.value) return false
  if (panelOpen.value) return true
  if (status.value === 'idle' || status.value === 'error') return false
  if (status.value === 'playing') return show.value
  return true
})

/* ---------------- 会话滤镜（复用 VBox PlayerControls 原生插件列表） ---------------- */

const rawPlugins = ref<PluginInfo[]>([])
const filterIds = ref<string[]>([])
let pluginsLoaded = false
let pluginsLoading = false

const needsFilters = computed(
  () => !props.config.buttons || props.config.buttons.includes('enhance'),
)

async function loadPlugins(): Promise<void> {
  if (pluginsLoaded || pluginsLoading) return
  pluginsLoading = true
  try {
    const overview = await api.pluginOverview()
    if (disposed) return
    pluginsLoaded = true
    rawPlugins.value = overview.disabled
      ? []
      : overview.plugins
          .filter(
            (plugin) =>
              plugin.status !== 'error' &&
              (plugin.shaders.length > 0 ||
                plugin.videoFilters.length > 0 ||
                plugin.audioFilters.length > 0),
          )
          .slice()
          .sort((a, b) => a.order - b.order)
  } catch {
    // 滤镜列表失败不影响控制条其余功能；下次挂载可重试
  } finally {
    pluginsLoading = false
  }
}

watch(
  needsFilters,
  (needed) => {
    if (needed) void loadPlugins()
  },
  { immediate: true },
)

const pluginItems = computed<PluginInfo[]>(() =>
  rawPlugins.value.map((plugin) => {
    const selected =
      plugin.shaders.find((shader) => shader.id === plugin.preset) ?? plugin.shaders[0]
    return {
      ...plugin,
      enabled: filterIds.value.includes(plugin.id),
      preset: selected?.id ?? '',
      // 会话滤镜只按包 id 附加，不展示 VBox 全局预设切换，避免修改全局设置。
      shaders: selected ? [selected] : [],
    }
  }),
)

async function onTogglePlugin(id: string, enabled: boolean): Promise<void> {
  const previous = filterIds.value
  const next = enabled
    ? previous.includes(id)
      ? previous
      : [...previous, id]
    : previous.filter((item) => item !== id)
  if (next === previous) return
  filterIds.value = next
  try {
    if (next.length) await api.pluginSetSessionFilters(next)
    else await api.pluginClearSessionFilters()
  } catch (error) {
    filterIds.value = previous
    ElMessage.error(api.formatError(error))
  }
}

/* ---------------- 适配 PlayerControls 声明式数据 ---------------- */

const episodes = computed<Episode[]>(() =>
  (props.config.episodes ?? []).map((episode) => ({ title: episode.title, url: '' })),
)

function emitAction(
  type: PluginPlayerControlsAction['type'],
  extra: Partial<PluginPlayerControlsAction> = {},
): void {
  emit('action', { controlsId: props.controlsId, type, ...extra })
}

onBeforeUnmount(() => {
  disposed = true
  clearHideTimer()
  if (filterIds.value.length) {
    void api.pluginClearSessionFilters().catch(() => {})
  }
})
</script>

<template>
  <div
    class="plugin-player-controls"
    @pointermove="noticeActivity"
    @pointerdown="noticeActivity"
  >
    <PlayerControls
      :state="state"
      :visible="visible"
      :buttons="config.buttons"
      :qualities="config.qualities ?? []"
      :active-quality="config.activeQuality ?? ''"
      :episodes="episodes"
      :active-episode="config.activeEpisode ?? -1"
      :loop="Boolean(config.loop)"
      :danmaku="Boolean(config.danmaku)"
      :enhance="'off'"
      :plugin-items="pluginItems"
      :intro-sec="config.introSec ?? null"
      :outro-sec="config.outroSec ?? null"
      :allow-pop-out="false"
      :allow-pop-in="false"
      :allow-pip="false"
      :fullscreen="fullscreen"
      :disabled="status === 'error'"
      @toggle="emitAction('toggle')"
      @seek="(sec: number) => emitAction('seek', { value: sec })"
      @volume="(value: number) => emitAction('volume', { value })"
      @mute="emitAction('mute')"
      @rate="(value: number) => emitAction('rate', { value })"
      @prev="emitAction('prev')"
      @next="emitAction('next')"
      @replay="emitAction('replay')"
      @select-episode="(index: number) => emitAction('select-episode', { index })"
      @toggle-loop="emitAction('toggle-loop')"
      @toggle-danmaku="emitAction('toggle-danmaku')"
      @select-quality="(qualityId: string) => emitAction('select-quality', { qualityId })"
      @set-intro="emitAction('set-intro')"
      @clear-intro="emitAction('clear-intro')"
      @set-outro="emitAction('set-outro')"
      @clear-outro="emitAction('clear-outro')"
      @fullscreen="emitAction('fullscreen')"
      @toggle-plugin="onTogglePlugin"
      @panel-toggle="panelOpen = $event"
    />
  </div>
</template>

<style scoped>
.plugin-player-controls {
  position: fixed;
  inset: 0;
  z-index: 4;
  pointer-events: none;
}
</style>
