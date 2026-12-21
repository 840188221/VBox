<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Session filter picker backed by the VBox host player's filters capability
// (GLSL shaders / FFmpeg lavfi filters / bundles).
import { computed, ref, watch } from 'vue'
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

const KIND_LABELS: Record<string, { title: string; hint: string }> = {
  shader: { title: 'GLSL 着色器', hint: 'GPU 着色器预设' },
  lavfi: { title: 'FFmpeg 滤镜', hint: 'lavfi 视频滤镜（软解）' },
  bundle: { title: '组合包', hint: '着色器与滤镜组合' },
}

const packs = ref<VBoxFilterPack[]>([])
const loading = ref(false)
const loaded = ref(false)
const error = ref('')

const activeSet = computed(() => new Set(props.activeIds))
const groups = computed<PackGroup[]>(() => {
  const order = ['shader', 'lavfi', 'bundle']
  const out: PackGroup[] = []
  for (const key of order) {
    const items = packs.value.filter((pack) => pack.kind === key)
    if (!items.length) continue
    const labels = KIND_LABELS[key] || { title: key, hint: '' }
    out.push({ key, title: labels.title, hint: labels.hint, items })
  }
  const other = packs.value.filter((pack) => !order.includes(pack.kind))
  if (other.length) out.push({ key: 'other', title: '其他滤镜', hint: '', items: other })
  return out
})

function friendlyFilterError(failure: unknown): string {
  const record = (failure || {}) as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'E_NOT_SUPPORTED' || code === 'E_NOT_AVAILABLE') return '当前 VBox 版本尚未开放滤镜能力'
  if (code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED') return '缺少 filters 权限或宿主拒绝访问滤镜'
  const message = typeof record.message === 'string' ? record.message.trim() : ''
  return message || '读取宿主滤镜列表失败'
}

async function loadPacks(): Promise<void> {
  const host = getVbox()
  const filters = host?.filters
  if (!filters || typeof filters.list !== 'function') {
    packs.value = []
    loaded.value = true
    error.value = '当前 VBox 未提供播放器滤镜能力'
    return
  }
  loading.value = true
  error.value = ''
  try {
    const result = await filters.list()
    packs.value = Array.isArray(result) ? result : []
    loaded.value = true
  } catch (failure) {
    packs.value = []
    loaded.value = true
    error.value = friendlyFilterError(failure)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open && !loaded.value && !loading.value) void loadPacks()
  },
)
</script>

<template>
  <template v-if="open">
    <div class="hg-panel-backdrop" @click="emit('close')"></div>
    <section class="hg-filter-panel" role="dialog" aria-modal="true" aria-label="视频滤镜">
      <header class="hg-sheet-head">
        <div class="hg-sheet-title">
          <AppIcon name="filter" :size="16" />
          <span>画面滤镜</span>
          <small>{{ activeIds.length }} 个已启用</small>
        </div>
        <div class="hg-sheet-actions">
          <button
            v-if="activeIds.length"
            type="button"
            class="hg-text-btn"
            @click="emit('clear')"
          >
            清除
          </button>
          <button type="button" class="hg-icon-btn" aria-label="关闭滤镜" @click="emit('close')">
            <AppIcon name="close" :size="16" />
          </button>
        </div>
      </header>

      <div v-if="loading" class="hg-panel-loading">
        <AppIcon name="loader" :size="18" class="hg-spin" />
        <span>正在读取宿主滤镜包…</span>
      </div>
      <div v-else-if="error" class="hg-panel-empty" role="status">
        {{ error }}
      </div>
      <div v-else-if="!packs.length" class="hg-panel-empty">
        宿主未安装 GLSL 着色器或 FFmpeg 滤镜包
      </div>
      <div v-else class="hg-filter-groups">
        <section v-for="group in groups" :key="group.key" class="hg-filter-group">
          <div class="hg-filter-group-head">
            <span>{{ group.title }}</span>
            <small v-if="group.hint">{{ group.hint }}</small>
          </div>
          <button
            v-for="pack in group.items"
            :key="pack.id"
            type="button"
            class="hg-filter-item"
            :class="{ 'is-active': activeSet.has(pack.id), 'is-disabled': pack.enabled === false }"
            :disabled="pack.enabled === false"
            :title="pack.description || pack.name"
            @click="emit('toggle', pack.id)"
          >
            <span class="hg-filter-check" aria-hidden="true">
              <AppIcon v-if="activeSet.has(pack.id)" name="check" :size="13" />
            </span>
            <span class="hg-filter-copy">
              <strong>{{ pack.name || pack.id }}</strong>
              <small>{{ pack.description || pack.author || pack.kind }}</small>
            </span>
            <span v-if="pack.enabled === false" class="hg-filter-badge">未启用</span>
          </button>
        </section>
      </div>
      <footer class="hg-sheet-foot">
        由 VBox 宿主播放器应用，切换分集时会自动重新挂载所选滤镜。
      </footer>
    </section>
  </template>
</template>
