<!-- 搜索页 · 搜索历史：标签（非 small / 非白底），可点击回填、可单项删除、可清空 -->
<script setup lang="ts">
import SolarIcon from '@/components/SolarIcon.vue'

defineProps<{
  /** 历史关键词（由 useSearchStore 持久化，最多 20 条） */
  items: string[]
}>()

const emit = defineEmits<{
  (e: 'pick', keyword: string): void
  (e: 'remove', keyword: string): void
  (e: 'clear'): void
}>()
</script>

<template>
  <section class="keyword-history vbox-panel" aria-labelledby="search-history-title">
    <header class="head">
      <h2 id="search-history-title" class="label">搜索历史</h2>
      <button
        v-if="items.length"
        type="button"
        class="vbox-search-clear clear"
        @click="emit('clear')"
      >
        清空
      </button>
    </header>

    <el-scrollbar class="history-scroll">
      <div v-if="items.length" class="chips vbox-search-history-chips">
        <span v-for="keyword in items" :key="keyword" class="vbox-search-chip chip">
          <button
            type="button"
            class="vbox-search-chip__pick chip-pick"
            :title="keyword"
            @click="emit('pick', keyword)"
          >
            {{ keyword }}
          </button>
          <button
            type="button"
            class="vbox-search-chip__remove chip-remove"
            :aria-label="`删除搜索历史 ${keyword}`"
            title="删除"
            @click="emit('remove', keyword)"
          >
            <SolarIcon name="close" size="10" />
          </button>
        </span>
      </div>
      <p v-else class="empty">暂无搜索历史，搜索后会记录在这里</p>
    </el-scrollbar>
  </section>
</template>

<style scoped>
.keyword-history {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: var(--space-3);
  overflow: hidden;
}

.head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.label {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.clear {
  cursor: pointer;
}

.history-scroll {
  flex: 1 1 0%;
  width: 100%;
  height: auto;
  min-height: 0;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: var(--space-2);
  min-height: 0;
}

.chip {
  height: auto;
  min-height: 26px;
  max-width: 100%;
}

.chip-pick {
  max-width: none;
  height: auto;
  min-height: 24px;
  padding: var(--space-1) var(--space-1) var(--space-1) var(--space-2);
  overflow: visible;
  line-height: 1.35;
  text-align: left;
  text-overflow: clip;
  white-space: normal;
  overflow-wrap: anywhere;
}

.chip-remove {
  flex: none;
}

.empty {
  margin: 0;
  color: var(--text-faint);
  font-size: var(--fs-meta);
}
</style>
