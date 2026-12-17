// Build the self-contained crypto bundle injected into plugin iframes.
// Run automatically before Tauri builds via build.rs; can also be run manually:
//   node scripts/build-plugin-crypto.mjs
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const entry = path.join(root, 'scripts', 'plugin-crypto-entry.js')
const outfile = path.join(root, 'src-tauri', 'src', 'plugin_crypto.js')

await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  legalComments: 'none',
  outfile,
  logLevel: 'warning',
})

const { size } = await import('node:fs').then((fs) => fs.promises.stat(outfile))
console.log(`plugin_crypto.js generated (${(size / 1024).toFixed(1)} KB)`)
