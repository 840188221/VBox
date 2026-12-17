// Package a .vboxpkg (ZIP) containing only plugin.json and dist/ at the root.
// Usage: node scripts/package.mjs [output-file]
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync, strToU8 } from 'fflate'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifestPath = join(root, 'plugin.json')
const distDir = join(root, 'dist')

if (!existsSync(manifestPath)) throw new Error('plugin.json is missing')
if (!existsSync(join(distDir, 'index.html'))) {
  throw new Error('dist/index.html is missing — run "npm run build" first')
}

const manifestRaw = readFileSync(manifestPath)
const manifest = JSON.parse(manifestRaw.toString('utf8'))
if (!manifest.version || !manifest.id) throw new Error('plugin.json lacks id/version')
if (manifest.entry !== 'dist/index.html') throw new Error('unexpected entry: ' + manifest.entry)

const entries = {}
entries['plugin.json'] = new Uint8Array(manifestRaw)

function addDir(dir, prefix) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const rel = posix.join(prefix, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      addDir(full, rel)
    } else {
      if (name.endsWith('.map')) throw new Error(`source map must not be packaged: ${rel}`)
      entries[rel] = new Uint8Array(readFileSync(full))
    }
  }
}
addDir(distDir, 'dist')

// Verify the entry HTML exists in the archive and uses only relative assets.
const html = readFileSync(join(distDir, 'index.html'), 'utf8')
if (/(?:src|href)\s*=\s*["']\/(?!\/)/.test(html)) throw new Error('dist/index.html has root-absolute asset paths')

const outName = process.argv[2] || `hongguo-vbox-${manifest.version}.vboxpkg`
const outPath = join(root, outName)

const zipped = zipSync(entries, { level: 9 })
writeFileSync(outPath, zipped)

const hash = createHash('sha256').update(zipped).digest('hex')
console.log(`package: ${outPath}`)
console.log(`entries: ${Object.keys(entries).sort().join(', ')}`)
console.log(`bytes: ${zipped.length}`)
console.log(`sha256: ${hash}`)
