<!-- 设置页 · 运行时：Python / JRE / Node / FFmpeg，一行一个运行时，按需展开完整配置 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import SolarIcon from '@/components/SolarIcon.vue'
import HintBar from '@/components/HintBar.vue'
import * as api from '@/api'
import PythonSection from './PythonSection.vue'
import JvmSection from './JvmSection.vue'
import NodeSection from './NodeSection.vue'
import FfmpegSection from './FfmpegSection.vue'
import type {
  FfmpegStatus,
  JvmStatus,
  NodeStatus,
  PythonStatus,
} from '@/types'

type RuntimeKey = 'python' | 'jvm' | 'node' | 'ffmpeg'

interface RuntimeRow {
  key: RuntimeKey
  label: string
  summary: string
  ready: boolean | null
  cta: string
}

const python = ref<PythonStatus | null>(null)
const jvm = ref<JvmStatus | null>(null)
const node = ref<NodeStatus | null>(null)
const ffmpeg = ref<FfmpegStatus | null>(null)
const loading = ref(false)
const openKey = ref<RuntimeKey | null>(null)
const mountedKeys = ref<RuntimeKey[]>([])

function toggle(key: RuntimeKey) {
  if (openKey.value === key) {
    openKey.value = null
    return
  }
  openKey.value = key
  if (!mountedKeys.value.includes(key)) mountedKeys.value.push(key)
}

function tone(ready: boolean | null): string {
  if (ready === null) return 'is-idle'
  return ready ? 'is-ok' : 'is-bad'
}

const rows = computed<RuntimeRow[]>(() => {
  const pythonReady = python.value ? python.value.available : null
  const jvmReady = jvm.value ? jvm.value.available : null
  const nodeReady = node.value ? node.value.available : null
  const ffmpegReady = ffmpeg.value ? ffmpeg.value.available : null

  return [
    {
      key: 'python',
      label: 'Python',
      summary: python.value
        ? python.value.available
          ? `${python.value.version ? `Python ${python.value.version}` : '已就绪'} · 执行 .py 蜘蛛脚本`
          : '未找到可用解释器 · 执行 .py 蜘蛛脚本'
        : '未检测 · 执行 .py 蜘蛛脚本',
      ready: pythonReady,
      cta: pythonReady === false ? '修复方法' : '配置',
    },
    {
      key: 'jvm',
      label: 'JRE',
      summary: jvm.value
        ? jvm.value.available
          ? '运行时就绪 · 运行 jar 蜘蛛（兼容层）'
          : '未找到可用 JRE · 运行 jar 蜘蛛（兼容层）'
        : '未检测 · 运行 jar 蜘蛛（兼容层）',
      ready: jvmReady,
      cta: jvmReady === false ? '修复方法' : '配置',
    },
    {
      key: 'node',
      label: 'Node.js',
      summary: node.value
        ? node.value.available
          ? `${node.value.version ? `Node ${node.value.version}` : '已就绪'} · 运行 drpy 规则`
          : '未找到可用 Node.js · 运行 drpy 规则'
        : '未检测 · 运行 drpy 规则',
      ready: nodeReady,
      cta: nodeReady === false ? '修复方法' : '配置',
    },
    {
      key: 'ffmpeg',
      label: 'FFmpeg',
      summary: ffmpeg.value
        ? ffmpeg.value.available
          ? `${ffmpeg.value.version ? `FFmpeg ${ffmpeg.value.version}` : '已就绪'} · AES 解密与音轨合并`
          : '未找到可用 FFmpeg · AES 解密与音轨合并'
        : '未检测 · AES 解密与音轨合并',
      ready: ffmpegReady,
      cta: ffmpegReady === false ? '修复方法' : '配置',
    },
  ]
})

async function load() {
  if (api.demoMode || loading.value) return
  loading.value = true
  const [p, j, n, f] = await Promise.allSettled([
    api.pythonStatus(),
    api.jvmStatus(),
    api.nodeStatus(),
    api.ffmpegStatus(),
  ])
  if (p.status === 'fulfilled') python.value = p.value
  if (j.status === 'fulfilled') jvm.value = j.value
  if (n.status === 'fulfilled') node.value = n.value
  if (f.status === 'fulfilled') ffmpeg.value = f.value
  loading.value = false
}

async function reload() {
  mountedKeys.value = []
  await load()
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="settings-section runtime-section" aria-labelledby="settings-runtime">
    <header class="section-head">
      <div class="section-head-text">
        <div class="section-heading">
          <h2 id="settings-runtime" class="section-title">运行时</h2>
          <el-popover
            placement="bottom-start"
            :width="360"
            trigger="click"
            popper-class="settings-help-popover"
          >
            <template #reference>
              <button
                type="button"
                class="help-button"
                aria-label="运行时说明"
              >
                <SolarIcon
                  name="info-circle"
                  :size="16"
                />
              </button>
            </template>
            <div class="help-content">
              <p>VBox 的脚本与媒体能力依赖这四类运行时：Python 执行 .py 蜘蛛，JRE 运行带兼容层的 jar 蜘蛛，Node.js 执行 drpy 规则，FFmpeg 负责 SAMPLE-AES 解密、音轨合并与兜底保存。</p>
              <p>正式安装包会尽量内置；未就绪时点「修复方法」查看配置与安装步骤。</p>
            </div>
          </el-popover>
        </div>
      </div>
      <el-button
        text
        size="small"
        :loading="loading"
        :disabled="api.demoMode"
        @click="reload"
      >
        <template #icon><SolarIcon name="refresh" /></template>
        重新检测
      </el-button>
    </header>

    <HintBar v-if="api.demoMode">
      浏览器预览模式：运行时检测不可用；桌面端（Tauri）才会真正探测本机环境。
    </HintBar>

    <div class="runtime-list">
      <div
        v-for="row in rows"
        :key="row.key"
        class="runtime-row"
      >
        <button
          type="button"
          class="runtime-row__toggle"
          :aria-expanded="openKey === row.key"
          :aria-controls="`runtime-${row.key}`"
          @click="toggle(row.key)"
        >
          <span
            class="runtime-dot"
            :class="tone(row.ready)"
            aria-hidden="true"
          />
          <span class="runtime-row__main">
            <span class="runtime-row__title">{{ row.label }}</span>
            <span class="runtime-row__summary">{{ row.summary }}</span>
          </span>
          <span class="runtime-row__cta">{{ row.cta }}</span>
          <SolarIcon
            name="alt-arrow-down"
            :size="16"
            class="runtime-row__chevron"
            :class="{ open: openKey === row.key }"
          />
        </button>

        <div
          v-if="mountedKeys.includes(row.key)"
          v-show="openKey === row.key"
          :id="`runtime-${row.key}`"
          class="runtime-row__detail"
          role="region"
          :aria-label="`${row.label} 详情`"
        >
          <PythonSection v-if="row.key === 'python'" />
          <JvmSection v-else-if="row.key === 'jvm'" />
          <NodeSection v-else-if="row.key === 'node'" />
          <FfmpegSection v-else />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>

/* 保留：运行时详情插槽头部样式 */
.runtime-row {
  border-bottom: 1px solid var(--border-lighter);
}

.runtime-row:last-child {
  border-bottom: 0;
}

.runtime-row__toggle {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-3) 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.runtime-row__toggle:hover .runtime-row__title,
.runtime-row__toggle:focus-visible .runtime-row__title {
  color: var(--accent);
}

.runtime-row__toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}

.runtime-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-faint);
}

.runtime-dot.is-ok {
  background: var(--el-color-success);
}

.runtime-dot.is-bad {
  background: var(--el-color-warning);
}

.runtime-row__main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.runtime-row__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
}

.runtime-row__summary {
  font-size: 13px;
  color: var(--text-muted);
}

.runtime-row__cta {
  flex: none;
  font-size: 13px;
  color: var(--accent);
}

.runtime-row__chevron {
  flex: none;
  color: var(--text-muted);
  transition: transform 0.18s ease;
}

.runtime-row__chevron.open {
  transform: rotate(180deg);
}

.runtime-row__detail {
  padding: 0 0 var(--space-4);
  border-top: 1px solid var(--border-lighter);
}

.runtime-row__detail :deep(.section-head) {
  display: none;
}

.runtime-row__detail :deep(.settings-section) {
  padding-top: 0;
}
</style>
