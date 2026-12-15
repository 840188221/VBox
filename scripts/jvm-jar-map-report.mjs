// 对基线 jar 逐只生成“类/方法映射覆盖报告”。
//
// 用法：
//   node scripts/jvm-jar-map-report.mjs --baseline <merged.json> --jars <raw-jar-dir>
//        [--out report.json] [--md report.md] [--limit 30]
//
// 流程：raw jar → vbox_cli jvm-convert → GapScan --report → 汇总。
// 只输出 api、jar md5、类/方法计数与缺失名单；不输出订阅 URL、ext 或配置内容。
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const valueOf = (name, fallback = null) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : fallback
}
const baselineFile = valueOf('--baseline')
const jarDir = valueOf('--jars')
const outFile = valueOf('--out', path.resolve('.probe-out/jar-map-report.json'))
const mdFile = valueOf('--md', null)
const limitIdx = argv.indexOf('--limit')
const limit = limitIdx >= 0 ? Number(argv[limitIdx + 1]) || 30 : 30
if (!baselineFile || !jarDir) {
  console.error('用法: node scripts/jvm-jar-map-report.mjs --baseline <merged.json> --jars <dir> [--out report.json] [--md report.md] [--limit 30]')
  process.exit(2)
}

const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
const wanted = new Map()
for (const row of baseline.rows || []) {
  if (!row.jarMd5 || wanted.has(row.jarMd5)) continue
  wanted.set(row.jarMd5, row)
}

const files = fs
  .readdirSync(jarDir)
  .filter((f) => f.toLowerCase().endsWith('.jar'))
  .map((f) => path.join(jarDir, f))
const byMd5 = new Map()
for (const file of files) {
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex')
  byMd5.set(md5, file)
}

const tmpDir = path.resolve('.probe-out/jar-map-tmp')
fs.mkdirSync(tmpDir, { recursive: true })
const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo'
const rows = []
let done = 0

for (const [md5, baselineRow] of wanted) {
  if (rows.length >= limit) break
  const row = {
    api: baselineRow.api,
    jarMd5: md5,
    baselineOk: Boolean(baselineRow.ok),
    baselineError: baselineRow.error || null,
    convertOk: false,
    convertError: null,
    classRefs: 0,
    missingClasses: 0,
    methodRefs: 0,
    missingMethods: 0,
    missingClassList: [],
    missingMethodList: [],
  }
  rows.push(row)
  const rawJar = byMd5.get(md5)
  if (!rawJar) {
    row.convertError = 'local jar not found'
    continue
  }
  const conv = spawnSync(
    cargo,
    ['run', '-q', '-p', 'vbox_cli', '--', 'jvm-convert', '--jar', rawJar, '--json'],
    { encoding: 'utf8' },
  )
  if (conv.status !== 0) {
    row.convertError = 'convert failed'
    continue
  }
  let converted
  try {
    converted = JSON.parse(conv.stdout)
  } catch {
    row.convertError = 'convert json parse failed'
    continue
  }
  row.convertOk = true
  const outJar = converted.output
  if (!outJar || !fs.existsSync(outJar)) {
    row.convertOk = false
    row.convertError = 'converted jar missing'
    continue
  }

  const prefix = `${done}-${md5.slice(0, 8)}`
  const gapsOut = path.join(tmpDir, `${prefix}.gaps.json`)
  const manualOut = path.join(tmpDir, `${prefix}.manual.json`)
  const reportOut = path.join(tmpDir, `${prefix}.report.json`)
  const scan = spawnSync(
    process.execPath,
    [
      path.resolve('scripts/jvm-gap-scan.mjs'),
      outJar,
      '--out',
      gapsOut,
      '--manual',
      manualOut,
      '--report',
      reportOut,
    ],
    { encoding: 'utf8' },
  )
  if (scan.status !== 0 || !fs.existsSync(reportOut)) {
    row.convertError = 'gap scan failed'
    continue
  }
  const report = JSON.parse(fs.readFileSync(reportOut, 'utf8'))
  row.classRefs = report.classRefs || 0
  row.missingClasses = report.missingClasses || 0
  row.methodRefs = report.methodRefs || 0
  row.missingMethods = report.missingMethods || 0
  row.missingClassList = (report.missingClassList || []).slice(0, 8)
  row.missingMethodList = (report.missingMethodList || []).slice(0, 8)
  done++
  console.log(
    `[${rows.length}/${Math.min(wanted.size, limit)}] ${row.api} ${md5.slice(0, 8)} ` +
      `类 ${row.classRefs - row.missingClasses}/${row.classRefs} / ` +
      `方法 ${row.methodRefs - row.missingMethods}/${row.methodRefs}`,
  )
}

const okRows = rows.filter((r) => r.convertOk)
const sum = (key) => okRows.reduce((n, r) => n + r[key], 0)
const doc = {
  schema: 1,
  generatedAt: '2026-12-10',
  baseline: path.basename(baselineFile),
  total: rows.length,
  converted: okRows.length,
  classRefs: sum('classRefs'),
  missingClasses: sum('missingClasses'),
  methodRefs: sum('methodRefs'),
  missingMethods: sum('missingMethods'),
  rows,
}
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, JSON.stringify(doc, null, 2) + '\n')
console.log(`已写入 ${outFile}`)

if (mdFile) {
  const lines = []
  lines.push('| # | api | jar md5 | 类覆盖 | 方法覆盖 | 缺失类 | 缺失方法 | 基线结果 |')
  lines.push('|---:|---|---|---|---:|---:|---:|---|')
  rows.forEach((r, i) => {
    const cls = r.classRefs ? `${r.classRefs - r.missingClasses}/${r.classRefs}` : '-'
    const mtd = r.methodRefs ? `${r.methodRefs - r.missingMethods}/${r.methodRefs}` : '-'
    lines.push(
      `| ${i + 1} | \`${r.api}\` | \`${r.jarMd5.slice(0, 8)}\` | ${cls} | ${mtd} | ${r.missingClasses} | ${r.missingMethods} | ${r.baselineOk ? '✅' : '❌ ' + (r.baselineError || '')} |`,
    )
  })
  fs.mkdirSync(path.dirname(mdFile), { recursive: true })
  fs.writeFileSync(mdFile, lines.join('\n') + '\n')
  console.log(`已写入 ${mdFile}`)
}
