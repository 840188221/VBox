<!-- 设置页 · 插件文档（插件管理的二级内容）：规范 / 开发手册 / AI 开发规范 / 类型声明
     文档源在仓库 src/docs/plugins/，通过 ?raw 随应用打包，不依赖网络。 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import * as api from '@/api'
import HintBar from '@/components/HintBar.vue'
import MarkdownView from '@/components/MarkdownView.vue'
import SolarIcon from '@/components/SolarIcon.vue'
import StatusTabs from '@/components/StatusTabs.vue'
import { copyToClipboard } from '@/utils/clipboard'
import { renderMarkdown } from '@/utils/markdown'
import { useUiStore } from '@/store/ui'
import readmeSource from '../../../docs/plugins/README.md?raw'
import specSource from '../../../docs/plugins/spec.md?raw'
import manualSource from '../../../docs/plugins/manual.md?raw'
import aiSource from '../../../docs/plugins/ai-development.md?raw'
import typesSource from '../../../docs/plugins/vbox-api.d.ts?raw'

type DocKey = 'readme' | 'spec' | 'manual' | 'ai' | 'types'

interface PluginDoc {
  key: DocKey
  label: string
  file: string
  source: string
}

const DOCS: readonly PluginDoc[] = [
  { key: 'readme', label: '总览', file: 'README.md', source: readmeSource },
  { key: 'spec', label: '插件规范', file: 'spec.md', source: specSource },
  { key: 'manual', label: '开发手册', file: 'manual.md', source: manualSource },
  { key: 'ai', label: 'AI 开发规范', file: 'ai-development.md', source: aiSource },
  { key: 'types', label: '类型声明', file: 'vbox-api.d.ts', source: typesSource },
]

const DOC_TABS = DOCS.map((doc) => ({ value: doc.key, label: doc.label }))

const props = defineProps<{
  embedded?: boolean
}>()

const ui = useUiStore()
const activeKey = ref<DocKey>('readme')
const copied = ref(false)
const sectionEl = ref<HTMLElement | null>(null)
let copyTimer: number | undefined

const activeDoc = computed(() => DOCS.find((doc) => doc.key === activeKey.value) ?? DOCS[0])

/** 类型声明按 ts 代码块渲染，其余文档按 Markdown 渲染。 */
const rendered = computed(() => {
  const doc = activeDoc.value
  if (doc.key === 'types') return renderMarkdown(`~~~ts\n${doc.source}\n~~~`)
  return renderMarkdown(doc.source)
})

const toc = computed(() => rendered.value.headings.filter((heading) => heading.level >= 2 && heading.level <= 3))

const fullPath = computed(() => `src/docs/plugins/${activeDoc.value.file}`)

function clearCopyTimer() {
  if (copyTimer !== undefined) {
    window.clearTimeout(copyTimer)
    copyTimer = undefined
  }
}

function selectDoc(key: DocKey) {
  if (key === activeKey.value) return
  activeKey.value = key
  copied.value = false
  clearCopyTimer()
  // 切换文档后回到文档区域顶部，避免停留在另一篇文档的滚动位置
  void nextTick(() => {
    sectionEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

function scrollToHeading(id: string) {
  const el = sectionEl.value?.querySelector<HTMLElement>(`#${id}`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function onLink(href: string) {
  if (!href || href === '#') return

  if (href.startsWith('#')) {
    scrollToHeading(href.slice(1))
    return
  }

  if (/^https?:\/\//i.test(href)) {
    try {
      await api.pluginOpenUrl(href)
    } catch (error) {
      ui.notify('打开链接失败：' + api.formatError(error), 'error')
    }
    return
  }

  // 文档之间的相对链接，如 ./spec.md：直接切换到对应文档标签
  const file = href.split('#')[0].split('?')[0].split('/').pop() ?? ''
  const target = DOCS.find((doc) => doc.file === file)
  if (target) {
    selectDoc(target.key)
    return
  }

  ui.notify('暂不支持在设置页打开此链接', 'info')
}

async function copyCurrent() {
  try {
    await copyToClipboard(activeDoc.value.source)
    copied.value = true
    ui.notify(`已复制 ${activeDoc.value.file}`, 'success')
    clearCopyTimer()
    copyTimer = window.setTimeout(() => {
      copied.value = false
      copyTimer = undefined
    }, 1800)
  } catch (error) {
    ui.notify('复制失败：' + (error instanceof Error ? error.message : String(error)), 'error')
  }
}

onBeforeUnmount(clearCopyTimer)
</script>

<template>
  <section
    ref="sectionEl"
    class="settings-section docs-section"
    :class="{ 'is-embedded': props.embedded }"
    :aria-labelledby="props.embedded ? undefined : 'settings-plugin-docs'"
    :aria-label="props.embedded ? '插件开发文档' : undefined"
  >
    <header v-if="!props.embedded" class="section-head">
      <div class="section-heading">
        <h2 id="settings-plugin-docs" class="section-title">插件开发</h2>
        <span class="docs-version">规范 v1.0</span>
      </div>
    </header>

    <HintBar variant="info" class="docs-hint">
      插件是运行在沙箱 iframe 里的 HTML 应用，通过宿主注入的 <code>window.vbox</code> 调用播放、下载、滤镜与存储能力。带「规划」标记的能力需要更新版本的 VBox，调用前先用 <code>vbox.supports()</code> 检测。
    </HintBar>

    <div class="docs-toolbar">
      <StatusTabs
        :model-value="activeKey"
        :items="DOC_TABS"
        aria-label="插件开发文档"
        wrap
        @update:model-value="selectDoc"
      />

      <div class="docs-tools">
        <span class="docs-file" :title="fullPath">{{ activeDoc.file }}</span>
        <button
          type="button"
          class="docs-copy"
          :class="{ 'is-copied': copied }"
          @click="copyCurrent"
        >
          <SolarIcon :name="copied ? 'check-circle' : 'copy'" :size="14" />
          {{ copied ? '已复制' : '复制当前文档' }}
        </button>
      </div>
    </div>

    <div class="docs-layout" :class="{ 'is-single': toc.length === 0 }">
      <nav v-if="toc.length" class="docs-toc" aria-label="本页目录">
        <p class="docs-toc-title">本页目录</p>
        <div class="docs-toc-list">
          <button
            v-for="heading in toc"
            :key="heading.id"
            type="button"
            class="docs-toc-item"
            :class="`is-level-${heading.level}`"
            @click="scrollToHeading(heading.id)"
          >
            {{ heading.text }}
          </button>
        </div>
      </nav>

      <div class="docs-content">
        <MarkdownView :html="rendered.html" @link="onLink" />
      </div>
    </div>
  </section>
</template>

<style scoped>

/* 保留：文档提示 code 样式，内容样式 */
.docs-section {
  scroll-margin-top: 64px;
}

.docs-section.is-embedded {
  scroll-margin-top: 12px;
  padding: 0;
}

.docs-section.is-embedded .docs-toc {
  top: 12px;
}

.docs-section.is-embedded .docs-toc-list {
  max-height: calc(100vh - 330px);
}

.docs-version {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.2px;
}

.docs-hint :deep(code) {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 11.5px;
}

.docs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
}

.docs-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-left: auto;
}

.docs-file {
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
}

.docs-copy {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-regular);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease),
    border-color 0.16s var(--ease),
    color 0.16s var(--ease);
}

.docs-copy:hover {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
}

.docs-copy:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.docs-copy.is-copied {
  border-color: color-mix(in srgb, var(--success) 35%, transparent);
  background: var(--success-weak);
  color: var(--success);
}

.docs-layout {
  display: grid;
  grid-template-columns: 188px minmax(0, 1fr);
  align-items: start;
  gap: var(--space-5);
  margin-top: var(--space-4);
}

.docs-layout.is-single {
  grid-template-columns: minmax(0, 1fr);
}

.docs-toc {
  position: sticky;
  top: 64px;
  min-width: 0;
  padding-right: var(--space-3);
  border-right: 1px solid var(--border-light);
}

.docs-toc-title {
  margin: 0 0 8px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: 0.4px;
}

.docs-toc-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: calc(100vh - 190px);
  overflow-y: auto;
  scrollbar-width: thin;
}

.docs-toc-item {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease),
    color 0.16s var(--ease);
}

.docs-toc-item.is-level-3 {
  padding-left: 18px;
  font-size: 11.5px;
}

.docs-toc-item:hover {
  background: var(--surface-2);
  color: var(--text);
}

.docs-toc-item:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.docs-content {
  min-width: 0;
}

@media (max-width: 960px) {
  .docs-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-3);
  }

  .docs-toc {
    position: static;
    padding: 0 0 var(--space-2);
    border-right: 0;
    border-bottom: 1px solid var(--border-light);
  }

  .docs-toc-list {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px;
    max-height: none;
    overflow: visible;
  }

  .docs-toc-item {
    width: auto;
    padding: 4px 8px;
  }

  .docs-toc-item.is-level-3 {
    padding-left: 8px;
  }
}
</style>
