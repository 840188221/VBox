<!-- 插件独立窗口（plugin-window）：由侧栏插件项后的弹窗按钮打开。
     - 顶部是轻量自定义标题栏：拖拽区 / 缩回主窗口 / 插件图标与名称 / 最小化最大化关闭；
     - 背景层与主窗口 `.app-backdrop` 一样保留视频洞（clip-path 读取 --vbox-hole-*）；
     - 正文复用 `views/plugin/index.vue`，iframe 内仍是完整沙箱插件应用。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ElMessage } from 'element-plus'
import SolarIcon from '@/components/SolarIcon.vue'
import PluginView from '@/views/plugin/index.vue'
import { solarIcons, type SolarIconName } from '@/icons/solar'
import { usePluginsStore } from '@/store/plugins'
import { formatError, isTauri, pluginWindowRetract } from '@/api'

const route = useRoute()
const plugins = usePluginsStore()

const key = computed(() => String(route.params.key ?? ''))
const page = computed(() => String(route.params.page ?? ''))
const entry = computed(
  () =>
    plugins.navItems.find(
      (item) => item.key === key.value && item.page === page.value,
    ) ??
    plugins.navItems.find((item) => item.key === key.value) ??
    null,
)
const title = computed(() => entry.value?.title || entry.value?.pluginName || '插件')
const icon = computed<SolarIconName>(() => {
  const raw = entry.value?.icon
  return raw && raw in solarIcons ? (raw as SolarIconName) : 'box'
})

const appWindow = isTauri ? getCurrentWindow() : null
const isMaximized = ref(false)
const retracting = ref(false)
let unlistenResized: (() => void) | null = null

async function refreshMaximized(): Promise<void> {
  if (!appWindow) return
  try {
    isMaximized.value = await appWindow.isMaximized()
  } catch {
    // 浏览器预览 / 旧后端忽略
  }
}

async function onRetract(): Promise<void> {
  if (retracting.value) return
  if (!appWindow) return
  retracting.value = true
  try {
    await pluginWindowRetract(key.value, page.value)
    await appWindow.close()
  } catch (error) {
    ElMessage.error(`缩回主窗口失败：${formatError(error)}`)
  } finally {
    retracting.value = false
  }
}

async function onMinimize(): Promise<void> {
  try {
    await appWindow?.minimize()
  } catch {
    // 忽略
  }
}

async function onToggleMaximize(): Promise<void> {
  if (!appWindow) return
  try {
    await appWindow.toggleMaximize()
    await refreshMaximized()
  } catch {
    // 忽略
  }
}

async function onClose(): Promise<void> {
  try {
    await appWindow?.close()
  } catch {
    // 忽略
  }
}

onMounted(async () => {
  void plugins.refresh()
  await refreshMaximized()
  if (!appWindow) return
  try {
    unlistenResized = await appWindow.onResized(() => void refreshMaximized())
  } catch {
    // 忽略
  }
})

onBeforeUnmount(() => {
  unlistenResized?.()
  unlistenResized = null
})
</script>

<template>
  <div class="plugin-window">
    <div class="pw-backdrop" aria-hidden="true" />

    <header
      class="pw-titlebar"
      data-tauri-drag-region
      @dblclick="onToggleMaximize"
    >
      <button
        type="button"
        class="pw-retract"
        :disabled="retracting"
        aria-label="缩回主窗口"
        title="缩回主窗口（侧栏插件）"
        @click.stop="onRetract"
        @dblclick.stop
      >
        <SolarIcon name="quit-pip" :size="15" />
        <span>缩回</span>
      </button>

      <div class="pw-heading" data-tauri-drag-region>
        <SolarIcon class="pw-heading-icon" :name="icon" :size="15" />
        <span class="pw-title" data-tauri-drag-region>{{ title }}</span>
      </div>

      <div class="pw-drag" data-tauri-drag-region />

      <div class="pw-controls">
        <button
          type="button"
          class="pw-win-btn"
          title="最小化"
          aria-label="最小化"
          @click.stop="onMinimize"
          @dblclick.stop
        >
          <SolarIcon :size="14" name="minus" />
        </button>
        <button
          type="button"
          class="pw-win-btn"
          :title="isMaximized ? '还原' : '最大化'"
          :aria-label="isMaximized ? '还原' : '最大化'"
          @click.stop="onToggleMaximize"
          @dblclick.stop
        >
          <SolarIcon
            :size="13"
            :name="isMaximized ? 'minimize-square' : 'maximize-square'"
          />
        </button>
        <button
          type="button"
          class="pw-win-btn pw-win-close"
          title="关闭"
          aria-label="关闭"
          @click.stop="onClose"
          @dblclick.stop
        >
          <SolarIcon :size="14" name="close" />
        </button>
      </div>
    </header>

    <div class="pw-body">
      <PluginView />
    </div>
  </div>
</template>

<style scoped>
.plugin-window {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: transparent;
}

/* 背景层：与主窗口 .app-backdrop 同一套视频洞坐标；播放器表面从洞里露出 */
.pw-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background: var(--content-bg, var(--shell-bg));
  clip-path: var(--vbox-hole-clip, polygon(
    evenodd,
    0 0,
    100% 0,
    100% 100%,
    0 100%,
    0 0,
    var(--vbox-hole-x, 0px) var(--vbox-hole-y, 0px),
    var(--vbox-hole-x, 0px) calc(var(--vbox-hole-y, 0px) + var(--vbox-hole-h, 0px)),
    calc(var(--vbox-hole-x, 0px) + var(--vbox-hole-w, 0px))
      calc(var(--vbox-hole-y, 0px) + var(--vbox-hole-h, 0px)),
    calc(var(--vbox-hole-x, 0px) + var(--vbox-hole-w, 0px)) var(--vbox-hole-y, 0px),
    var(--vbox-hole-x, 0px) var(--vbox-hole-y, 0px)
  ));
}

.pw-titlebar {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  flex: none;
  gap: 8px;
  height: var(--titlebar-h, 38px);
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--border-light, rgba(127, 127, 127, 0.16));
  background: var(--shell-bg);
  color: var(--text-regular);
  user-select: none;
}

.pw-retract {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 5px;
  height: 26px;
  padding: 0 10px 0 8px;
  border: 1px solid var(--border-light, rgba(127, 127, 127, 0.18));
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--text-regular);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition:
    background-color 0.15s var(--ease),
    border-color 0.15s var(--ease),
    color 0.15s var(--ease);
}

.pw-retract:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-2));
  color: var(--text-strong);
}

.pw-retract:disabled {
  opacity: 0.6;
  cursor: default;
}

.pw-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pw-heading-icon {
  flex-shrink: 0;
  color: var(--accent);
}

.pw-title {
  overflow: hidden;
  max-width: 240px;
  color: var(--text-strong);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pw-drag {
  flex: 1;
  min-width: 12px;
  height: 100%;
}

.pw-controls {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
}

.pw-win-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    background-color 0.15s var(--ease),
    color 0.15s var(--ease);
}

.pw-win-btn:hover {
  background: var(--surface-2);
  color: var(--text-strong);
}

.pw-win-close:hover {
  background: color-mix(in srgb, var(--el-color-danger, #f56c6c) 88%, transparent);
  color: #fff;
}

.pw-body {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: transparent;
}

/* 插件切到全屏时隐藏标题栏，让 iframe 占满整窗并配合全屏视频洞 */
:global(html[data-player-fullscreen]) .pw-titlebar {
  display: none;
}
</style>
