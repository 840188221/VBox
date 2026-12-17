// Post-build audit for the packaged dist/ directory.
// Run: node tests/audit-dist.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const dist = join(root, 'dist')

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const files = walk(dist)
const failures = []
const warnings = []

const jsFiles = files.filter((f) => f.endsWith('.js'))
const cssFiles = files.filter((f) => f.endsWith('.css'))
const htmlFiles = files.filter((f) => f.endsWith('.html'))

const forbiddenInJs = [
  [/\bfetch\s*\(/, 'fetch() call'],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/new\s+WebSocket\b/, 'WebSocket'],
  [/new\s+EventSource\b/, 'EventSource'],
  [/sendBeacon/, 'sendBeacon'],
  [/\blocalStorage\b/, 'localStorage'],
  [/\bsessionStorage\b/, 'sessionStorage'],
  [/\bindexedDB\b/, 'indexedDB'],
  [/document\s*\.\s*cookie/, 'document.cookie'],
  [/\beval\s*\(/, 'eval()'],
  [/new\s+Function\b/, 'new Function'],
  [/\bWebAssembly\b/, 'WebAssembly'],
  [/new\s+Worker\b/, 'Worker'],
  [/importScripts/, 'importScripts'],
  [/window\s*\.\s*open\s*\(/, 'window.open'],
  [/\bwindow\s*\.\s*(?:alert|confirm|prompt)\s*\(/, 'window.alert/confirm/prompt'],
  [/createWebHistory/, 'history router'],
  [/<iframe|<embed|<object|<portal/i, 'embedded browsing context'],
]

for (const file of jsFiles) {
  const text = readFileSync(file, 'utf8')
  const rel = relative(root, file)
  for (const [re, label] of forbiddenInJs) {
    if (re.test(text)) failures.push(`${rel}: forbidden ${label}`)
  }
  if (/sourceMappingURL=/.test(text)) failures.push(`${rel}: source map reference`)
  if (/\brequire\s*\(/.test(text)) warnings.push(`${rel}: contains require( (review)`)
  if (/\bprocess\s*\.\s*(?:env|version|nextTick)/.test(text)) warnings.push(`${rel}: contains process reference (review)`)
  if (/\/src\//.test(text)) warnings.push(`${rel}: contains /src/ reference (review)`)
}

for (const file of cssFiles) {
  const text = readFileSync(file, 'utf8')
  const rel = relative(root, file)
  if (/url\s*\(\s*['"]?\s*(?:https?:)?\/\//i.test(text)) failures.push(`${rel}: remote CSS url()`)
  if (/@import\s+/i.test(text)) failures.push(`${rel}: CSS @import`)
  if (/expression\s*\(/i.test(text)) failures.push(`${rel}: CSS expression()`)
  if (/sourceMappingURL=/.test(text)) failures.push(`${rel}: source map reference`)
}

for (const file of htmlFiles) {
  const text = readFileSync(file, 'utf8')
  const rel = relative(root, file)
  const scripts = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  for (const match of scripts) {
    const attrs = match[1]
    const inline = match[2].trim()
    if (!/\bsrc\s*=/.test(attrs)) failures.push(`${rel}: inline <script>`)
    if (inline) failures.push(`${rel}: script tag has inline body`)
    if (!/src\s*=\s*["']\.\//.test(attrs)) failures.push(`${rel}: script src is not relative`)
    if (/type\s*=\s*["']module["']/.test(attrs) === false) warnings.push(`${rel}: module script expected`)
  }
  if (/<script/i.test(text) === false) failures.push(`${rel}: no script tag`)
  if (/\son[a-z]+\s*=/i.test(text)) failures.push(`${rel}: inline event handler attribute`)
  if (/javascript:/i.test(text)) failures.push(`${rel}: javascript: URL`)
  if (/(?:src|href)\s*=\s*["']\/\//i.test(text)) failures.push(`${rel}: protocol-relative resource`)
  if (/(?:src|href)\s*=\s*["']\/(?!\/)/i.test(text)) failures.push(`${rel}: root-absolute asset path`)
  if (/<iframe|<embed|<object|<portal/i.test(text)) failures.push(`${rel}: embedded browsing context`)
}

for (const file of files) {
  const rel = relative(root, file)
  if (file.endsWith('.map')) failures.push(`${rel}: source map file in dist`)
  if (/\.(?:ts|tsx|vue|mjs|cjs)$/.test(file)) failures.push(`${rel}: source file in dist`)
  if (/(?:^|\/)(?:tests?|fixtures?|mocks?)\//i.test(rel)) failures.push(`${rel}: test/mock file in dist`)
}

console.log(`dist files: ${files.length}`)
for (const warning of warnings) console.log(`WARN ${warning}`)
if (failures.length) {
  for (const failure of failures) console.log(`FAIL ${failure}`)
  console.error(`${failures.length} audit failure(s)`)
  process.exit(1)
}
console.log('audit passed: no forbidden APIs, remote assets, source maps or absolute asset paths in dist')
