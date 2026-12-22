/** 来源下拉框：点播 / 直播 / 云盘 + 已安装（或开发中）插件名称。 */
<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { usePluginsStore } from '@/store/plugins'
import {
  LIBRARY_BUILTIN_SOURCES,
  pluginSourceKey,
  type LibrarySourceOption,
} from '@/utils/librarySource'

const props = defineProps<{
  modelValue: string
  ariaLabel?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const plugins = usePluginsStore()

const options = computed<LibrarySourceOption[]>(() => {
  const list = [...LIBRARY_BUILTIN_SOURCES]
  const seen = new Set<string>()
  for (const plugin of plugins.installed) {
    if (!plugin.id || seen.has(plugin.id)) continue
    seen.add(plugin.id)
    list.push({
      key: pluginSourceKey(plugin.id),
      label: plugin.name || plugin.id,
      kind: 'plugin',
      pluginId: plugin.id,
    })
  }
  for (const dev of plugins.dev) {
    if (!dev.pluginId || !dev.enabled || !dev.available || seen.has(dev.pluginId)) continue
    seen.add(dev.pluginId)
    list.push({
      key: pluginSourceKey(dev.pluginId),
      label: dev.name || dev.pluginId,
      kind: 'plugin',
      pluginId: dev.pluginId,
    })
  }
  return list
})

function onChange(value: unknown) {
  const next = String(value ?? '')
  if (next !== props.modelValue) emit('update:modelValue', next)
}

onMounted(() => {
  if (!plugins.loaded) void plugins.refresh()
})
</script>

<template>
  <el-select
    class="library-source-select"
    :model-value="modelValue"
    :aria-label="ariaLabel || '选择来源'"
    @update:model-value="onChange"
  >
    <el-option
      v-for="option in options"
      :key="option.key"
      :label="option.label"
      :value="option.key"
    />
  </el-select>
</template>

<style scoped>
.library-source-select {
  flex: none;
  width: max-content;
  min-width: 132px;
  max-width: 260px;
}

.library-source-select :deep(.el-select__wrapper) {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  min-height: 40px;
  padding: 0 28px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-card);
  box-shadow: var(--shadow-1);
  line-height: 1;
  transition: box-shadow 0.18s var(--ease);
}

.library-source-select :deep(.el-select__wrapper:hover),
.library-source-select :deep(.el-select__wrapper.is-focused) {
  border: 0;
  box-shadow: var(--shadow-1);
}

.library-source-select :deep(.el-select__selection) {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  min-width: 0;
  height: 100%;
  gap: 4px;
  line-height: 1;
}

.library-source-select :deep(.el-select__selected-item) {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
}

.library-source-select :deep(.el-select__placeholder) {
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  line-height: 1;
}

.library-source-select :deep(.el-select__suffix) {
  position: absolute;
  top: 50%;
  right: 12px;
  display: flex;
  align-items: center;
  transform: translateY(-50%);
  line-height: 1;
}

.library-source-select :deep(.el-select__caret) {
  color: var(--text-muted);
}
</style>
