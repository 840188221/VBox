/**
 * 轻量 Markdown 渲染器：只支持插件文档用到的语法，不依赖第三方库。
 *
 * 支持：ATX 标题、围栏代码块、表格、引用、有序/无序列表（含嵌套）、分隔线、
 * 段落，以及行内代码、加粗、链接。所有输入都会先转义，避免注入 HTML。
 * 输出是纯 HTML 字符串，可交给 `v-html` 渲染。
 */

export interface MarkdownHeading {
  id: string
  level: number
  text: string
}

export interface RenderedMarkdown {
  html: string
  headings: MarkdownHeading[]
}

interface ListItem {
  indent: number
  ordered: boolean
  text: string
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 去掉行内 Markdown 标记，供目录显示纯文本标题。 */
function stripInline(input: string): string {
  return input
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .trim()
}

/** 只允许安全的链接协议；其余一律降级为 `#`。输入已做过 HTML 转义。 */
function isSafeHref(href: string): boolean {
  const raw = href.replace(/&amp;/g, '&')
  return (
    raw.startsWith('#') ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    /^https?:\/\//i.test(raw) ||
    /^mailto:/i.test(raw)
  )
}

function renderInline(raw: string): string {
  const escaped = escapeHtml(raw)
  const codeSpans: string[] = []
  let text = escaped.replace(/`([^`\n]+)`/g, (_, code: string) => {
    codeSpans.push(`<code class="md-inline-code">${code}</code>`)
    return `\u0000${codeSpans.length - 1}\u0000`
  })

  text = text
    .replace(/\*\*([^*\n]+?)\*\*/g, (_, strong: string) => `<strong>${strong}</strong>`)
    .replace(/__([^_\n]+?)__/g, (_, strong: string) => `<strong>${strong}</strong>`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
      const safe = isSafeHref(href) ? href : '#'
      return `<a class="md-link" href="${safe}">${label}</a>`
    })

  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => codeSpans[Number(index)] ?? '')
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|')
  return cells.length > 0 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell))
}

/** 拆分表格行；忽略代码片段内和转义后的竖线。 */
function splitTableRow(line: string): string[] {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  const cells: string[] = []
  let current = ''
  let inCode = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && text[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function isListItem(line: string): boolean {
  return /^\s*(?:[-*+]|\d+\.)\s+/.test(line)
}

function parseListItem(line: string): ListItem | null {
  const match = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/)
  if (!match) return null
  return {
    indent: match[1].replace(/\t/g, '    ').length,
    ordered: /^\d+\.$/.test(match[2]),
    text: match[3],
  }
}

function renderListItemText(text: string): string {
  const task = text.match(/^\[( |x|X)\]\s+(.*)$/)
  if (task) {
    const checked = task[1].toLowerCase() === 'x'
    return `${checked ? '☑' : '☐'} ${renderInline(task[2])}`
  }
  return renderInline(text)
}

function renderListBlock(items: ListItem[]): string {
  let index = 0

  function buildList(): string {
    const first = items[index]
    const indent = first.indent
    const ordered = first.ordered
    const tag = ordered ? 'ol' : 'ul'
    let output = `<${tag} class="md-list">`
    while (index < items.length && items[index].indent === indent && items[index].ordered === ordered) {
      const item = items[index]
      index++
      let content = renderListItemText(item.text)
      while (index < items.length && items[index].indent > indent) {
        content += buildList()
      }
      output += `<li>${content}</li>`
    }
    output += `</${tag}>`
    return output
  }

  let output = ''
  while (index < items.length) output += buildList()
  return output
}

function renderQuoteLines(lines: string[]): string {
  let output = ''
  let buffer: string[] = []
  const flush = () => {
    if (buffer.length) {
      output += `<p class="md-p">${renderInline(buffer.join(' '))}</p>\n`
      buffer = []
    }
  }
  for (const line of lines) {
    if (line.trim() === '') flush()
    else buffer.push(line.trim())
  }
  flush()
  return output
}

/** 当前行是否是块级结构的起点（用于结束段落）。 */
function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index]
  if (line.trim() === '') return true
  if (/^#{1,6}\s+/.test(line)) return true
  if (/^\s*(```|~~~)/.test(line)) return true
  if (/^\s*>/.test(line)) return true
  if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) return true
  if (isListItem(line)) return true
  if (index + 1 < lines.length && line.includes('|') && isTableSeparator(lines[index + 1])) return true
  return false
}

/** 渲染 Markdown 源文本，返回 HTML 与标题列表。 */
export function renderMarkdown(source: string): RenderedMarkdown {
  const lines = String(source ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const headings: MarkdownHeading[] = []
  let headingSeq = 0
  let html = ''
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (line.trim() === '') {
      index++
      continue
    }

    // 围栏代码块
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/)
    if (fence) {
      const marker = fence[1]
      const language = fence[2] || ''
      index++
      const buffer: string[] = []
      while (index < lines.length) {
        const closing = lines[index].match(/^\s*(```|~~~)\s*$/)
        if (closing && closing[1] === marker) {
          index++
          break
        }
        buffer.push(lines[index])
        index++
      }
      const languageClass = language ? ` class="language-${language}"` : ''
      const languageAttr = language ? ` data-lang="${escapeHtml(language)}"` : ''
      html += `<pre class="md-code"${languageAttr}><code${languageClass}>${escapeHtml(buffer.join('\n'))}</code></pre>\n`
      continue
    }

    // 标题
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      headingSeq++
      const id = `md-h-${headingSeq}`
      const level = heading[1].length
      headings.push({ id, level, text: stripInline(heading[2]) })
      html += `<h${level} id="${id}" class="md-heading">${renderInline(heading[2])}</h${level}>\n`
      index++
      continue
    }

    // 分隔线
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      html += '<hr class="md-hr" />\n'
      index++
      continue
    }

    // 表格
    if (index + 1 < lines.length && line.includes('|') && isTableSeparator(lines[index + 1])) {
      const headerCells = splitTableRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length) {
        const rowLine = lines[index]
        if (rowLine.trim() === '' || !rowLine.includes('|') || startsBlock(lines, index)) break
        rows.push(splitTableRow(rowLine))
        index++
      }
      const headHtml = headerCells.map((cell) => `<th>${renderInline(cell)}</th>`).join('')
      const bodyHtml = rows
        .map((row) => {
          const cells = Array.from({ length: headerCells.length }, (_, cellIndex) => row[cellIndex] ?? '')
          return `<tr>${cells.map((cell) => `<td>${renderInline(cell)}</td>`).join('')}</tr>`
        })
        .join('')
      html += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>\n`
      continue
    }

    // 引用
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''))
        index++
      }
      html += `<blockquote class="md-quote">\n${renderQuoteLines(quoteLines)}</blockquote>\n`
      continue
    }

    // 列表
    if (isListItem(line)) {
      const items: ListItem[] = []
      while (index < lines.length && isListItem(lines[index])) {
        const item = parseListItem(lines[index])
        if (!item) break
        items.push(item)
        index++
      }
      html += `${renderListBlock(items)}\n`
      continue
    }

    // 段落：收集到空行或下一个块级结构
    const paragraph: string[] = []
    while (index < lines.length && !startsBlock(lines, index)) {
      paragraph.push(lines[index].trim())
      index++
    }
    if (paragraph.length === 0) {
      // 兜底：理论上不会走到这里，避免意外情况下死循环
      html += `<p class="md-p">${renderInline(line.trim())}</p>\n`
      index++
      continue
    }
    html += `<p class="md-p">${renderInline(paragraph.join(' '))}</p>\n`
  }

  return { html, headings }
}
