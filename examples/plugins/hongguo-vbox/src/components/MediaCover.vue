<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Remote images always go through vbox.media.image(); resolved proxy URLs are
// cached in memory only and never persisted.
import { onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { getVbox } from '../vbox-client'

const props = withDefaults(
  defineProps<{
    src?: string
    alt: string
    ratio?: string
    icon?: string
    /** Fill the parent box instead of enforcing the aspect ratio. */
    fill?: boolean
  }>(),
  { src: '', ratio: '2 / 3', icon: 'film', fill: false },
)

const CACHE_LIMIT = 160
const resolvedCache = new Map<string, string>()
let seq = 0
let mounted = true

const resolvedUrl = ref('')
const loaded = ref(false)
const failed = ref(false)

function canResolve(): boolean {
  const vbox = getVbox()
  if (!vbox) return false
  try {
    return typeof vbox.media?.image === 'function' && vbox.supports('media.image')
  } catch {
    return false
  }
}

async function resolveCover(src: string, token: number): Promise<void> {
  loaded.value = false
  failed.value = false
  if (!src) {
    resolvedUrl.value = ''
    return
  }
  const cached = resolvedCache.get(src)
  if (cached) {
    resolvedUrl.value = cached
    return
  }
  resolvedUrl.value = ''
  if (!canResolve()) {
    failed.value = true
    return
  }
  const vbox = getVbox()
  if (!vbox) return
  try {
    const url = await vbox.media.image({ url: src })
    if (!mounted || token !== seq) return
    if (typeof url === 'string' && url) {
      if (resolvedCache.size >= CACHE_LIMIT) {
        const first = resolvedCache.keys().next().value
        if (first !== undefined) resolvedCache.delete(first)
      }
      resolvedCache.set(src, url)
      resolvedUrl.value = url
    } else {
      failed.value = true
    }
  } catch {
    if (mounted && token === seq) failed.value = true
  }
}

watch(
  () => props.src,
  (src) => {
    const token = ++seq
    void resolveCover(src || '', token)
  },
  { immediate: true },
)

function onLoad(): void {
  loaded.value = true
}

function onError(): void {
  loaded.value = false
  failed.value = true
  resolvedUrl.value = ''
}

onBeforeUnmount(() => {
  mounted = false
  seq++
})
</script>

<template>
  <div
    class="media-cover"
    :class="{ 'is-failed': failed, 'is-fill': fill }"
    :style="fill ? undefined : { aspectRatio: ratio }"
  >
    <img
      v-if="resolvedUrl"
      class="media-cover-img"
      :class="{ 'is-loaded': loaded }"
      :src="resolvedUrl"
      :alt="alt"
      loading="lazy"
      decoding="async"
      draggable="false"
      @load="onLoad"
      @error="onError"
    />
    <div v-else class="media-cover-fallback" role="img" :aria-label="alt">
      <AppIcon :name="icon" :size="30" />
    </div>
    <span v-if="resolvedUrl && !loaded" class="media-cover-shimmer" aria-hidden="true"></span>
  </div>
</template>

<style scoped>
.media-cover {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--surface-inset);
  border: 1px solid var(--border-light);
  isolation: isolate;
}

.media-cover.is-fill {
  width: 100%;
  height: 100%;
  aspect-ratio: auto !important;
  border: 0;
  border-radius: 0;
}

.media-cover.is-fill .media-cover-img {
  object-fit: cover;
}

.media-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  opacity: 0;
  transition: opacity var(--dur-base) var(--ease);
}

.media-cover-img.is-loaded {
  opacity: 1;
}

.media-cover-fallback {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--text-faint);
  background:
    radial-gradient(120% 90% at 20% 10%, var(--accent-weak), transparent 60%),
    var(--surface-2);
}

.media-cover-shimmer {
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, color-mix(in srgb, var(--text) 8%, transparent) 50%, transparent 80%);
  background-size: 220% 100%;
  animation: cover-shimmer 1.4s linear infinite;
  pointer-events: none;
}

@keyframes cover-shimmer {
  from {
    background-position: 180% 0;
  }
  to {
    background-position: -40% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .media-cover-img {
    transition: none;
  }
  .media-cover-shimmer {
    animation: none;
    background: color-mix(in srgb, var(--text) 5%, transparent);
  }
}
</style>
