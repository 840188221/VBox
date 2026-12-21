<!-- Markdown 渲染视图：接收 renderMarkdown() 生成的 HTML；
     增强代码块（语言标签 + 复制按钮），并把链接点击交给父组件处理。 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { copyToClipboard } from '@/utils/clipboard'
import { useUiStore } from '@/store/ui'

const props = defineProps<{ html: string }>()
const emit = defineEmits<{ (e: 'link', href: string): void }>()

const ui = useUiStore()
const root = ref<HTMLElement | null>(null)
const copyTimers = new Set<number>()

/** 给每个代码块加头部（语言 + 复制按钮）；按钮随 v-html 重建。 */
function enhanceCodeBlocks() {
  const container = root.value
  if (!container) return
  for (const pre of Array.from(container.querySelectorAll<HTMLPreElement>('pre.md-code'))) {
    if (pre.dataset.enhanced === '1') continue
    pre.dataset.enhanced = '1'

    const head = document.createElement('div')
    head.className = 'md-code-head'
    const lang = document.createElement('span')
    lang.className = 'md-code-lang'
    lang.textContent = pre.dataset.lang || '代码'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'md-copy'
    button.setAttribute('aria-label', '复制代码')
    button.textContent = '复制'
    head.append(lang, button)
    pre.insertBefore(head, pre.firstChild)
  }
}

async function copyCode(button: HTMLButtonElement, text: string) {
  try {
    await copyToClipboard(text)
    button.textContent = '已复制'
    const timer = window.setTimeout(() => {
      button.textContent = '复制'
      copyTimers.delete(timer)
    }, 1600)
    copyTimers.add(timer)
  } catch (error) {
    ui.notify(`复制失败：${error instanceof Error ? error.message : String(error)}`, 'error')
  }
}

function onClick(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof Element)) return

  const copyButton = target.closest<HTMLButtonElement>('button.md-copy')
  if (copyButton) {
    event.preventDefault()
    const pre = copyButton.closest('pre.md-code')
    const text = pre?.querySelector('code')?.textContent ?? ''
    void copyCode(copyButton, text)
    return
  }

  const link = target.closest<HTMLAnchorElement>('a.md-link')
  if (link) {
    event.preventDefault()
    emit('link', link.getAttribute('href') ?? '')
  }
}

watch(
  () => props.html,
  () => enhanceCodeBlocks(),
  { flush: 'post' },
)

onMounted(enhanceCodeBlocks)

onBeforeUnmount(() => {
  for (const timer of copyTimers) window.clearTimeout(timer)
  copyTimers.clear()
})
</script>

<template>
  <div ref="root" class="markdown-view" @click="onClick" v-html="html" />
</template>

<style scoped>

/* 保留：v-html 注入的 markdown DOM 无 scopeId，必须穿透；且是本组件专属内容样式 */
.markdown-view {
  min-width: 0;
  color: var(--text-regular);
  font-size: var(--fs-body);
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.markdown-view :deep(.md-heading) {
  color: var(--text-strong);
  font-weight: 600;
  line-height: 1.35;
  scroll-margin-top: 72px;
}

.markdown-view :deep(h1.md-heading) {
  margin: 0 0 14px;
  font-size: 22px;
  letter-spacing: 0.2px;
}

.markdown-view :deep(h2.md-heading) {
  margin: 28px 0 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-light);
  font-size: 17px;
}

.markdown-view :deep(h3.md-heading) {
  margin: 22px 0 8px;
  font-size: 14.5px;
}

.markdown-view :deep(h4.md-heading) {
  margin: 16px 0 6px;
  font-size: 13.5px;
}

.markdown-view :deep(.md-p) {
  margin: 10px 0;
}

.markdown-view :deep(strong) {
  color: var(--text);
  font-weight: 600;
}

.markdown-view :deep(.md-link) {
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px solid var(--accent-weak-hover);
  overflow-wrap: anywhere;
}

.markdown-view :deep(.md-link:hover) {
  color: var(--accent-hover);
  border-bottom-color: var(--accent);
}

.markdown-view :deep(.md-inline-code) {
  padding: 1.5px 5px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.markdown-view :deep(.md-list) {
  margin: 8px 0;
  padding-left: 22px;
}

.markdown-view :deep(ol.md-list) {
  padding-left: 24px;
}

.markdown-view :deep(.md-list li) {
  margin: 4px 0;
}

.markdown-view :deep(.md-list li::marker) {
  color: var(--text-muted);
}

.markdown-view :deep(.md-list .md-list) {
  margin: 4px 0;
}

.markdown-view :deep(.md-quote) {
  margin: 12px 0;
  padding: 9px 12px;
  border-left: 3px solid var(--accent);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  background: var(--surface-2);
  color: var(--text-regular);
}

.markdown-view :deep(.md-quote .md-p) {
  margin: 0;
}

.markdown-view :deep(.md-quote .md-p + .md-p) {
  margin-top: 6px;
}

.markdown-view :deep(.md-hr) {
  margin: 20px 0;
  border: 0;
  border-top: 1px solid var(--border-light);
}

.markdown-view :deep(.md-code) {
  margin: 12px 0;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  line-height: 1.65;
  overflow: hidden;
}

.markdown-view :deep(.md-code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 5px 8px 5px 12px;
  border-bottom: 1px solid var(--border-light);
  background: var(--surface-3);
}

.markdown-view :deep(.md-code-lang) {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.2;
  letter-spacing: 0.3px;
}

.markdown-view :deep(.md-copy) {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 11.5px;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease),
    color 0.16s var(--ease);
}

.markdown-view :deep(.md-copy:hover) {
  background: var(--accent-weak);
  color: var(--accent);
}

.markdown-view :deep(.md-copy:focus-visible) {
  outline: none;
  box-shadow: var(--ring);
}

.markdown-view :deep(.md-code > code) {
  display: block;
  padding: 12px 14px;
  overflow-x: auto;
  background: transparent;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
  white-space: pre;
  tab-size: 2;
}

.markdown-view :deep(.md-table-wrap) {
  margin: 12px 0;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  overflow-x: auto;
}

.markdown-view :deep(.md-table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  line-height: 1.65;
}

.markdown-view :deep(.md-table th) {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-light);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.markdown-view :deep(.md-table td) {
  padding: 8px 12px;
  color: var(--text-regular);
  text-align: left;
  vertical-align: top;
}

.markdown-view :deep(.md-table tbody tr + tr td) {
  border-top: 1px solid var(--border-lighter);
}
</style>
