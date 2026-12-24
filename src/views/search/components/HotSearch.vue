<!-- 搜索页 · 热搜条目：豆瓣热门片名派生的 tag 标签云（可点击直接搜索） -->
<script setup lang="ts">
import SolarIcon from '@/components/SolarIcon.vue'

defineProps<{
  /** 热搜关键词（由 store 从豆瓣首页提取，失败时用兜底词） */
  items: string[]
  /** 正在拉取热搜数据 */
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'pick', keyword: string): void
}>()

/** 热力配色：越靠前越红，用一条 --heat 变量驱动小火焰颜色 */
function heatColor(index: number): string {
  if (index < 3) return 'var(--el-color-danger)'
  if (index < 8) return 'var(--el-color-warning)'
  return 'var(--el-color-primary)'
}
</script>

<template>
  <section class="hot-panel vbox-panel" aria-labelledby="search-hot-title">
    <header class="hot-head">
      <h2 id="search-hot-title" class="hot-title">热搜</h2>
      <span v-if="loading" class="hot-loading">更新中…</span>
    </header>
    <el-scrollbar class="hot-scroll">
      <div class="hot-tags">
        <button
          v-for="(keyword, index) in items"
          :key="keyword"
          class="hot-tag"
          :class="{ 'is-top': index < 3 }"
          type="button"
          :style="{ '--heat': heatColor(index) }"
          :title="keyword"
          @click="emit('pick', keyword)"
        >
          <SolarIcon name="flame" size="12" class="hot-icon" />
          <span class="hot-rank">{{ index + 1 }}</span>
          <span class="hot-word">{{ keyword }}</span>
        </button>
        <span v-if="!items.length && !loading" class="hot-empty">暂无热搜数据</span>
      </div>
    </el-scrollbar>
  </section>
</template>

<style scoped>
.hot-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: var(--space-3);
  overflow: hidden;
}

.hot-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.hot-title {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.hot-loading {
  color: var(--text-faint);
  font-size: var(--fs-meta);
}

.hot-scroll {
  flex: none;
  width: 100%;
  height: calc(30px * 3 + var(--space-1) * 2);
}

.hot-tags {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  align-items: center;
  gap: var(--space-1) var(--space-4);
}

.hot-tag {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  width: auto;
  max-width: 100%;
  height: 30px;
  min-width: 0;
  padding: 0 var(--space-1);
  overflow: hidden;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-regular);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.hot-tag.is-top {
  color: var(--text);
  font-weight: 600;
}

.hot-tag:hover,
.hot-tag.is-top:hover {
  background: var(--surface-2);
  color: var(--text);
}

.hot-tag:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.hot-icon {
  flex: none;
  color: var(--heat);
}

.hot-rank {
  flex: none;
  min-width: 0;
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.hot-word {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hot-empty {
  color: var(--text-faint);
  font-size: var(--fs-meta);
}
</style>
