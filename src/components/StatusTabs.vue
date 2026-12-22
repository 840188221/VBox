<!-- 通用状态筛选 tab：药丸分段样式（下载页 / 历史记录页共用）
     scrollable 时在胶囊内部左右两侧各出一枚箭头，内容横向滚动，滚到边界即收起 -->
<script setup lang="ts" generic="T extends string">
import { nextTick, onActivated, onMounted, onUnmounted, ref, watch } from 'vue'
import SolarIcon from '@/components/SolarIcon.vue'

const props = defineProps<{
  /** 选项列表（值 + 显示文案；title/muted/badge 为可选增强，供云盘胶囊等场景） */
  items: ReadonlyArray<{ value: T; label: string; title?: string; muted?: boolean; badge?: string }>
  /** 当前选中值 */
  modelValue: T
  /** 无障碍标签（如「下载状态筛选」） */
  ariaLabel?: string
  /** 允许换行（选项较多时使用） */
  wrap?: boolean
  /** 内容溢出时在胶囊内横向滚动，两端按需显示箭头 */
  scrollable?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: T): void
  (e: 'change', value: T): void
}>()

const viewport = ref<HTMLElement | null>(null)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
let resizeObserver: ResizeObserver | null = null

function updateArrows() {
  const el = viewport.value
  if (!el || !props.scrollable) {
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  canScrollLeft.value = el.scrollLeft > 1
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}

/** 箭头一次滚 70% 视口（至少 160px），平滑滚动 */
function scrollByStep(direction: -1 | 1) {
  const el = viewport.value
  if (!el) return
  const step = Math.max(160, Math.round(el.clientWidth * 0.7))
  el.scrollBy({ left: direction * step, behavior: 'smooth' })
}

/** 纵向滚轮 → 横向滚动；未溢出时不拦截，滚轮照常滚页面 */
function onWheel(event: WheelEvent) {
  const el = viewport.value
  if (!props.scrollable || !el || el.scrollWidth <= el.clientWidth + 1) return
  event.preventDefault()
  el.scrollLeft += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
}

function select(value: T) {
  emit('update:modelValue', value)
  emit('change', value)
}

watch(
  () => props.items,
  () => void nextTick(updateArrows),
)

onMounted(() => {
  if (!props.scrollable) return
  const el = viewport.value
  if (!el) return
  resizeObserver = new ResizeObserver(updateArrows)
  resizeObserver.observe(el)
  void nextTick(updateArrows)
})

onActivated(() => void nextTick(updateArrows))

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

defineExpose({ updateArrows })
</script>

<template>
  <div
    class="status-tabs vbox-segmented"
    :class="{ 'is-scrollable': scrollable, 'vbox-segmented--wrap': wrap }"
    @wheel="onWheel"
  >
    <el-button
      v-if="scrollable"
      class="tabs-arrow is-left"
      :class="{ 'is-hidden': !canScrollLeft }"
      circle
      :aria-hidden="!canScrollLeft"
      :tabindex="canScrollLeft ? 0 : -1"
      aria-label="向前滚动"
      @click="scrollByStep(-1)"
    >
      <SolarIcon name="alt-arrow-left" :size="16" />
    </el-button>

    <div
      ref="viewport"
      class="tabs-viewport vbox-segmented__viewport"
      role="tablist"
      :aria-label="ariaLabel"
      @scroll.passive="updateArrows"
    >
      <button
        v-for="item in items"
        :key="item.value"
        type="button"
        class="status-tab vbox-segmented__item"
        :class="{ 'is-active': item.value === modelValue, 'is-muted': item.muted }"
        role="tab"
        :aria-selected="item.value === modelValue"
        :title="item.title"
        @click="select(item.value)"
      >
        {{ item.label }}
        <span
          v-if="item.badge"
          class="status-tab-badge vbox-segmented__count vbox-segmented__count--alert"
        >{{ item.badge }}</span>
      </button>
    </div>

    <el-button
      v-if="scrollable"
      class="tabs-arrow is-right"
      :class="{ 'is-hidden': !canScrollRight }"
      circle
      :aria-hidden="!canScrollRight"
      :tabindex="canScrollRight ? 0 : -1"
      aria-label="向后滚动"
      @click="scrollByStep(1)"
    >
      <SolarIcon name="alt-arrow-right" :size="16" />
    </el-button>
  </div>
</template>

<style scoped>
/* 胶囊与选项视觉来自共享 UI Kit（.vbox-segmented / .vbox-segmented__item），
   这里只保留横向滚动时的边界箭头定位。 */
.tabs-arrow {
  position: absolute;
  top: 50%;
  z-index: 2;
  margin: 0;
  transform: translateY(-50%);
  transition:
    opacity .16s var(--ease),
    transform .16s var(--ease),
    background-color .16s var(--ease),
    color .16s var(--ease);
}

.tabs-arrow.is-left {
  left: 4px;
}

.tabs-arrow.is-right {
  right: 4px;
}

.tabs-arrow.is-hidden {
  opacity: 0;
  transform: translateY(-50%) scale(.9);
  pointer-events: none;
}
</style>
