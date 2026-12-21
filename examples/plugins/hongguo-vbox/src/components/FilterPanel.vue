<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Session filter picker backed by vbox.filters, styled after VBox PlayerControls popovers.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { getVbox } from '../vbox-client'

const props = defineProps<{
  open: boolean
  activeIds: string[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'toggle', id: string): void
  (e: 'clear'): void
}>()

interface PackGroup {
  key: string
  title: string
  hint: string
  items: VBoxFilterPack[]
}

const KIND_LABELS: Record<string, { title: string; hint: string; short: string }> = {
  shader: { title: '着色器', hint: 'GLSL', short: '着色器' },
  lavfi: { title: '滤镜', hint: 'FFmpeg lavfi', short: '滤镜' },
  bundle: { title: '组合', hint: '着色器 + 滤镜', short: '组合' },
}

const packs = ref<VBoxFilterPack[]>([])
const loading = ref(false)
const error = ref('')

const activeSet = computed(() => new Set(props.activeIds))
const groups = computed<PackGroup[]>(() => {
  const order = ['shader', 'lavfi', 'bundle']
  const out: PackGroup[] = []
  for (const key of order) {
    const items = packs.value.filter((pack) => pack.kind === key)
    if (!items.length) continue
    const labels = KIND_LABELS[key] || { title: key, hint: '', short: key }
    out.push({ key, title: labels.title, hint: labels.hint, items })
  }
  const other = packs.value.filter((pack) => !order.includes(pack.kind))
  if (other.length) out.push({ key: 'other', title: '其他', hint: '', items: other })
  return out
})

function friendlyFilterError(failure: unknown): string {
  const record = (failure || {}) as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'E_NOT_SUPPORTED') return '当前 VBox 版本尚未开放滤镜能力'
  if (code === 'E_PERMISSION' || code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED') {
    return '缺少 filters 权限或宿主拒绝访问滤镜'
  }
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  return message || '读取宿主滤镜列表失败'
}

async function loadPacks(): Promise<void> {
  if (loading.value) return
  const filters = getVbox()?.filters
  if (!filters || typeof filters.list !== 'function') {
    packs.value = []
    error.value = '当前 VBox 未提供播放器滤镜能力'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const result = await filters.list()
    packs.value = Array.isArray(result) ? result : []
  } catch (failure) {
    packs.value = []
    error.value = friendlyFilterError(failure)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      if (!loading.value) void loadPacks()
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeydown)
    }
    if (open && typeof window !== 'undefined') window.addEventListener('keydown', onKeydown)
  },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown)
})

function kindLabel(kind: string): string {
  return KIND_LABELS[kind]?.short || kind || '滤镜'
}
</script>

<template>
  <template v-if="open">
    <div class="hg-panel-backdrop" @click="emit('close')"></div>
    <section class="hg-filter-panel player-popover" role="dialog" aria-modal="true" aria-label="视频滤镜">
      <div class="pop-head pop-head--plugins">
        <span>滤镜</span>
        <span class="pop-count">{{ activeIds.length }} 个已启用</span>
      </div>

      <div v-if="loading && !packs.length" class="hg-panel-loading">
        <AppIcon name="loader" :size="16" class="hg-spin" />
        <span>正在读取滤镜包…</span>
      </div>
      <div v-else-if="error" class="pop-empty hg-filter-error" role="status">
        <span>{{ error }}</span>
        <button type="button" class="hg-text-btn" @click="loadPacks">重试</button>
      </div>
      <div v-else-if="!packs.length" class="pop-empty">未安装 GLSL 着色器或 FFmpeg 滤镜包</div>
      <div v-else class="track-list track-list--plugins">
        <section v-for="group in groups" :key="group.key" class="plugin-group">
          <div class="plugin-group-head">
            <span>{{ group.title }}</span>
            <span v-if="group.hint" class="plugin-group-hint">{{ group.hint }}</span>
          </div>
          <div v-for="pack in group.items" :key="pack.id" class="plugin-entry">
            <button
              type="button"
              class="track-item"
              :class="{ 'is-current': activeSet.has(pack.id) }"
              :aria-pressed="activeSet.has(pack.id)"
              :title="pack.description || pack.name"
              @click="emit('toggle', pack.id)"
            >
              <AppIcon v-if="activeSet.has(pack.id)" name="check" :size="14" />
              <span class="track-text ellipsis-1">{{ pack.name || pack.id }}</span>
              <span
                v-if="group.key === 'lavfi' || group.key === 'bundle'"
                class="plugin-decode is-soft"
                title="启用后会切到 CPU 软解（lavfi 视频滤镜）"
              >
                软解
              </span>
              <span class="track-lang">{{ pack.enabled ? '全局已启用' : kindLabel(pack.kind) }}</span>
            </button>
          </div>
        </section>
      </div>

      <div class="pop-hint hg-filter-hint">
        <span>适用于当前播放会话；切换分集后自动重新应用。</span>
        <button
          v-if="activeIds.length"
          type="button"
          class="hg-text-btn"
          @click="emit('clear')"
        >
          清除全部
        </button>
      </div>
    </section>
  </template>
</template>
