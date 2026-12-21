<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Single inline SVG icon family (1.8px stroke, 24x24 grid) so the plugin
// ships no remote icon fonts or image assets.
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    name: string
    size?: number | string
    strokeWidth?: number
    filled?: boolean
  }>(),
  { size: 20, strokeWidth: 1.8, filled: false },
)

const PATHS: Record<string, string[]> = {
  home: ['M3 10.8 12 3l9 7.8', 'M5.2 9.6V20h13.6V9.6', 'M9.5 20v-6h5v6'],
  search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z', 'm16.2 16.2 4.6 4.6'],
  wand: ['m4 20 11.5-11.5', 'm14.5 5.5 4 4', 'M6 4v3', 'M4.5 5.5h3', 'M18 14v3', 'M16.5 15.5h3'],
  history: ['M3.2 12a8.8 8.8 0 1 0 2.7-6.3L3 8.2', 'M3 3.5v4.7h4.7', 'M12 7.5v5l3.2 2'],
  user: ['M20 21a8 8 0 0 0-16 0', 'M12 3.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  play: ['M8 5.2v13.6L19 12 8 5.2Z'],
  pause: ['M8 5v14', 'M16 5v14'],
  heart: ['M12 20.2S4.2 15.2 4.2 9.6A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7.8 2.6c0 5.6-7.8 10.6-7.8 10.6Z'],
  bookmark: ['M6 4h12a1 1 0 0 1 1 1v15l-7-4.2L5 20V5a1 1 0 0 1 1-1Z'],
  copy: ['M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  refresh: ['M20 11a8 8 0 0 0-14.6-3.2', 'M4 3.8v4.4h4.4', 'M4 13a8 8 0 0 0 14.6 3.2', 'M20 20.2v-4.4h-4.4'],
  clapperboard: [
    'M4 8.5h16v10a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-10Z',
    'M4 8.5 5.2 5.5A1.2 1.2 0 0 1 6.4 4.7l12.3 1.6a1.2 1.2 0 0 1 1 1.4l-.4 1.8',
    'm8 4 2.6 4.3M13 5l2.6 3.6',
  ],
  film: ['M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z', 'M7 4v16M17 4v16', 'M3 9h4M17 9h4', 'M3 15h4M17 15h4'],
  alert: ['M12 3.2 2.8 19.8h18.4L12 3.2Z', 'M12 9.2v4.6', 'M12 17.1h.01'],
  info: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 11v5.2', 'M12 7.6h.01'],
  sparkles: [
    'M11.5 3.5 13 8l4.5 1.5L13 11l-1.5 4.5L10 11 5.5 9.5 10 8l1.5-4.5Z',
    'M18.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z',
  ],
  arrowRight: ['M5 12h14', 'm13 6 6 6-6 6'],
  arrowLeft: ['M19 12H5', 'm11 18-6-6 6-6'],
  check: ['m5 12.2 4.5 4.5L19.2 6.5'],
  close: ['m6 6 12 12M18 6 6 18'],
  message: [
    'M20 11.5a8 8 0 0 1-8 7.5H5l-2 2v-9.5a8 8 0 1 1 17 0Z',
    'M8.5 10.5h7',
    'M8.5 14h4.5',
  ],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  volume: [
    'M4 9.5h3l4-3.5v12l-4-3.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z',
    'M15.5 8.5a5 5 0 0 1 0 7',
    'M18 6a8.5 8.5 0 0 1 0 12',
  ],
  mute: [
    'M4 9.5h3l4-3.5v12l-4-3.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z',
    'm16 9 5 6',
    'm21 9-5 6',
  ],
  filter: [
    'M4 6h16',
    'M4 12h16',
    'M4 18h16',
    'M9 4v4',
    'M15 10v4',
    'M7 16v4',
  ],
  skipBack: [
    'M18 5.5v13L8 12l10-6.5Z',
    'M5.5 5v14',
  ],
  skipForward: [
    'M6 5.5v13L16 12 6 5.5Z',
    'M18.5 5v14',
  ],
  list: ['M8 6h12', 'M8 12h12', 'M8 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
  loader: ['M12 3a9 9 0 1 0 9 9'],
}

const paths = computed(() => PATHS[props.name] ?? PATHS.info)
const pixelSize = computed(() => (typeof props.size === 'number' ? `${props.size}px` : props.size))
</script>

<template>
  <svg
    class="app-icon"
    :width="pixelSize"
    :height="pixelSize"
    viewBox="0 0 24 24"
    :fill="filled ? 'currentColor' : 'none'"
    :stroke="filled ? 'none' : 'currentColor'"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path v-for="(d, index) in paths" :key="index" :d="d" />
  </svg>
</template>
