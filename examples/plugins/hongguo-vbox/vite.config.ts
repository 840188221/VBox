import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: './',
  plugins: [vue()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    emptyOutDir: true,
    target: 'es2020',
    // No modulepreload links are emitted for this single-entry bundle, and the
    // polyfill would inject a global `fetch()` call (forbidden in the sandbox).
    modulePreload: false,
  },
})
