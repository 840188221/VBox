// 生成发布说明的「更新内容」段：按 新增 / 修改 / 删除 / 界面 四类归类提交记录。
//
// 用法：
//   node scripts/release-notes.mjs --from v0.1.6 --to HEAD
//   node scripts/release-notes.mjs --count 40
//   RELEASE_NOTES="手工说明" node scripts/release-notes.mjs
//
// 规则：手工提供 RELEASE_NOTES / NOTES 时原样输出；否则读取 git 提交主题，
// 跳过发布/文档/测试/构建等非用户可见提交，并按提交类型与关键词归类。
import { execFileSync } from 'node:child_process'

const CATEGORIES = ['新增', '修改', '删除', '界面']

function parseArgs(argv) {
  const out = { from: '', to: 'HEAD', count: 40 }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--from') out.from = argv[++i] || ''
    else if (arg === '--to') out.to = argv[++i] || 'HEAD'
    else if (arg === '--count') out.count = Math.max(1, Number.parseInt(argv[++i] || '40', 10) || 40)
  }
  return out
}

function gitLog(range, to, count) {
  const args = ['log', '--no-merges', '--pretty=format:%s']
  if (range) args.push(`${range}..${to}`)
  else args.push('-n', String(count), to)
  try {
    const text = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 2 * 1024 * 1024,
    }).trim()
    return text ? text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

function classify(raw) {
  const subject = String(raw || '').trim()
  if (!subject) return null
  if (/^chore\((?:release|catalog)\)/i.test(subject)) return null
  if (/^Merge\s/i.test(subject)) return null

  const match = subject.match(/^([a-zA-Z]+)(?:\(([^)]+)\))?!?:\s*(.+)$/)
  const type = match ? match[1].toLowerCase() : ''
  const scope = match ? (match[2] || '').toLowerCase() : ''
  const text = match ? match[3].trim() : subject

  // 文档 / 测试 / 纯杂务提交不进入面向用户的版本说明。
  if (['docs', 'test', 'ci', 'build', 'chore'].includes(type)) return null

  const deletePattern = /(删除|移除|撤掉|去掉|下线|废弃|revert|remove|drop|delete)/i
  const uiPattern =
    /(界面|样式|布局|外观|视觉|主题|页头|页脚|侧栏|导航|弹窗|对话框|圆角|玻璃|按钮|图标|字体|滚动条|响应式|ui\b|ux\b|style|layout|theme|glass|control|controls)/i
  const addPattern = /^(新增|增加|添加|支持|引入|接入|加入|完善|实现)/
  const fixPattern = /^(修复|优化|调整|更新|改进|限制|兼容|处理|统一|重构|默认|避免|防止|减少|提升|允许|补齐|同步)/

  if (type === 'revert' || deletePattern.test(subject)) {
    return { category: '删除', text }
  }
  if (!type) {
    if (uiPattern.test(subject)) return { category: '界面', text }
    if (addPattern.test(text)) return { category: '新增', text }
    return { category: '修改', text }
  }
  if (type === 'style' || /^(ui|ux|style|theme|layout|settings|appearance)$/.test(scope)) {
    return { category: '界面', text }
  }
  if (type === 'feat') return { category: '新增', text }
  if (['fix', 'refactor', 'perf'].includes(type)) return { category: '修改', text }
  if (uiPattern.test(subject)) return { category: '界面', text }
  if (addPattern.test(text)) return { category: '新增', text }
  if (fixPattern.test(text)) return { category: '修改', text }
  return null
}

function main() {
  const manual = (process.env.RELEASE_NOTES || process.env.NOTES || '').trim()
  if (manual) {
    process.stdout.write(`${manual}\n`)
    return
  }
  const opts = parseArgs(process.argv.slice(2))
  const groups = Object.fromEntries(CATEGORIES.map((name) => [name, []]))
  const seen = new Set()
  for (const subject of gitLog(opts.from, opts.to, opts.count)) {
    const item = classify(subject)
    if (!item) continue
    const key = `${item.category}:${item.text}`
    if (seen.has(key)) continue
    seen.add(key)
    groups[item.category].push(item.text)
  }
  const lines = []
  for (const name of CATEGORIES) {
    lines.push(`${name}：`)
    const items = groups[name]
    if (items.length) {
      for (const item of items) lines.push(`- ${item}`)
    } else {
      lines.push('- 无')
    }
    lines.push('')
  }
  process.stdout.write(`${lines.join('\n').trimEnd()}\n`)
}

main()
