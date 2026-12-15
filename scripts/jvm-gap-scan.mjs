// 扫描已经 dex2jar 过的蜘蛛 jar，找出兼容层缺口方法，写入 jvm/compat/gaps.json。
//
// 用法：
//   node scripts/jvm-gap-scan.mjs <converted.jar|classes-dir> [--dry] [--include-unsafe]
//                                  [--out jvm/compat/gaps.json] [--manual jvm/compat/gaps-manual.json]
//                                  [--report report.json]
//
// 默认只生成「替代值是安全的」缺口（void / 基本类型 / UI 路径对象），
// 其余（Context / Uri / os / net / database 等 core 方法）写入 gaps-manual.json，
// 作为「必须按 AOSP 真实现」的工作队列，不会被 stubs-gap.jar 使用。
//
// 前置：
//   - 先跑 `node scripts/build-jvm.mjs`（需要 stubs.jar / jvm-tools.jar）；
//   - 原始 DEX 伪装 jar 先转换：`cargo run -p vbox_cli -- jvm-convert --jar <path>`。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
if (!args.length || args[0].startsWith('-')) {
  console.error(
    '用法: node scripts/jvm-gap-scan.mjs <converted.jar|classes-dir> [--dry] [--include-unsafe] [--out path] [--manual path]',
  )
  process.exit(2)
}
const input = path.resolve(args[0])
const dry = args.includes('--dry')
const includeUnsafe = args.includes('--include-unsafe')
const flagValue = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? path.resolve(args[i + 1]) : fallback
}
const outFile = flagValue('--out', path.join(root, 'jvm', 'compat', 'gaps.json'))
const manualFile = flagValue('--manual', path.join(root, 'jvm', 'compat', 'gaps-manual.json'))
const reportFile = flagValue('--report', null)

const runtimeDirs = [
  path.join(root, 'src-tauri', 'resources', 'jvm'),
  path.join(root, '.vbox-jvm-work'),
]
const runtime = runtimeDirs.find((d) => existsSync(path.join(d, 'stubs.jar')))
if (!runtime) {
  console.error('找不到 stubs.jar：先跑 node scripts/build-jvm.mjs')
  process.exit(1)
}
const stubsJar = path.join(runtime, 'stubs.jar')
const toolsJar = path.join(runtime, 'jvm-tools.jar')
if (!existsSync(toolsJar)) {
  console.error(`找不到 ${toolsJar}：先跑 node scripts/build-jvm.mjs`)
  process.exit(1)
}

const vendorAsm = path.join(root, 'jvm', 'vendor', 'dex2jar')
const asmJars = existsSync(vendorAsm)
  ? readdirSync(vendorAsm)
      .filter((f) => f.startsWith('asm') && f.endsWith('.jar'))
      .sort()
      .map((f) => path.join(vendorAsm, f))
  : []
const gsonJar = path.join(root, 'jvm', 'vendor', 'gson-2.10.1.jar')
const cp = [toolsJar, ...asmJars, existsSync(gsonJar) ? gsonJar : '']
  .filter(Boolean)
  .join(path.delimiter)

const java = process.env.VBOX_JAVA_HOME
  ? path.join(process.env.VBOX_JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  : 'java'

const cliArgs = ['-cp', cp, 'tvbox.compat.GapScan', stubsJar, input]
if (dry) {
  cliArgs.push('--include-unsafe')
} else {
  cliArgs.push('--out', outFile)
  if (!includeUnsafe) cliArgs.push('--manual', manualFile)
  if (reportFile) cliArgs.push('--report', reportFile)
}
const res = spawnSync(java, cliArgs, { encoding: 'utf8' })
if (res.error) {
  console.error(`java 启动失败：${res.error.message}`)
  process.exit(1)
}
if (res.stderr) process.stderr.write(res.stderr)
if (res.status !== 0) {
  console.error(`gap-scan 失败（exit ${res.status}）`)
  process.exit(res.status || 1)
}

const text = dry ? res.stdout : readFileSync(outFile, 'utf8')
let parsed
try {
  parsed = JSON.parse(text)
} catch (e) {
  console.error(`输出不是 JSON：${e.message}`)
  process.exit(1)
}
const gaps = parsed.gaps || []
console.log(`可替代缺口：${gaps.length}`)
for (const g of gaps.slice(0, 12)) {
  console.log(`  ${g.static ? 'static ' : ''}${g.class.replaceAll('/', '.')}.${g.name}${g.proto}`)
}
if (!dry) {
  console.log(`已写入 ${outFile}`)
  if (!includeUnsafe) console.log(`人工实现队列：${manualFile}`)
  if (reportFile && existsSync(reportFile)) {
    const report = JSON.parse(readFileSync(reportFile, 'utf8'))
    console.log(
      `映射覆盖：类 ${report.classRefs}（缺 ${report.missingClasses}） / ` +
        `方法 ${report.methodRefs}（缺 ${report.missingMethods}）`,
    )
  }
}
