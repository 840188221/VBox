// 合并多次 `vbox_cli jvm-baseline --json --out ...` 的结果，按 jar md5 去重。
//
// 用法：
//   node scripts/jvm-baseline-merge.mjs <dir-or-json...> --out <merged.json> [--md <report.md>] [--limit 30]
//
// 输入/输出都只有 api、jar md5、结果与错误码，不含订阅 URL、ext 或播放地址。
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const limitIdx = args.indexOf('--limit')
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) || 30 : 30
const outIdx = args.indexOf('--out')
const mdIdx = args.indexOf('--md')
const outFile = outIdx >= 0 ? args[outIdx + 1] : null
const mdFile = mdIdx >= 0 ? args[mdIdx + 1] : null
const inputs = args.filter((a, i) => {
  if (a.startsWith('--')) return false
  if (i > 0 && ['--limit', '--out', '--md'].includes(args[i - 1])) return false
  return true
})
if (!inputs.length) {
  console.error('用法: node scripts/jvm-baseline-merge.mjs <dir-or-json...> --out <merged.json> [--md <report.md>] [--limit 30]')
  process.exit(2)
}

const files = []
for (const input of inputs) {
  const abs = path.resolve(input)
  if (fs.statSync(abs).isDirectory()) {
    for (const name of fs.readdirSync(abs)) {
      if (/^baseline-.*\.json$/i.test(name)) files.push(path.join(abs, name))
    }
  } else {
    files.push(abs)
  }
}
files.sort()

const rows = []
const seen = new Set()
for (const file of files) {
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    continue
  }
  for (const row of doc.rows || []) {
    const key = row.jarMd5
      ? `md5:${row.jarMd5}`
      : `fail:${row.api}:${row.error || 'unknown'}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ ...row, source: path.basename(file) })
    if (rows.length >= limit) break
  }
  if (rows.length >= limit) break
}

const ok = rows.filter((r) => r.ok).length
const byError = new Map()
const byApi = new Set()
for (const r of rows) {
  byApi.add(r.api)
  if (r.error) byError.set(r.error, (byError.get(r.error) || 0) + 1)
}
let jvmRev = null
try {
  const manifest = JSON.parse(
    fs.readFileSync('src-tauri/resources/jvm/manifest.json', 'utf8'),
  )
  jvmRev = manifest.rev || null
} catch {
  // ignore
}
const merged = {
  schema: 1,
  generatedAt: '2026-12-10',
  jvmRev,
  total: rows.length,
  ok,
  failed: rows.length - ok,
  uniqueApis: byApi.size,
  errors: Object.fromEntries([...byError].sort((a, b) => b[1] - a[1])),
  rows,
}

if (outFile) {
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(merged, null, 2) + '\n')
  console.log(`已写入 ${outFile}（${rows.length} 行 / 成功 ${ok}）`)
}
if (mdFile) {
  const lines = []
  lines.push('| # | api | jar md5（前 8 位） | 结果 | 分类 | 视频 | 错误码 | 首个缺口 | 耗时 |')
  lines.push('|---:|---|---|---|---:|---:|---|---|---:|')
  rows.forEach((r, i) => {
    lines.push(
      `| ${i + 1} | \`${r.api}\` | \`${(r.jarMd5 || '-').slice(0, 8)}\` | ${r.ok ? '✅' : '❌'} | ${r.categories ?? 0} | ${r.videos ?? 0} | ${r.error ? '`' + r.error + '`' : '-'} | ${r.firstMissingPrimitive ? '`' + r.firstMissingPrimitive + '`' : '-'} | ${r.elapsedMs ?? 0} ms |`,
    )
  })
  fs.mkdirSync(path.dirname(path.resolve(mdFile)), { recursive: true })
  fs.writeFileSync(mdFile, lines.join('\n') + '\n')
  console.log(`已写入 ${mdFile}`)
}
if (!outFile && !mdFile) console.log(JSON.stringify(merged, null, 2))
