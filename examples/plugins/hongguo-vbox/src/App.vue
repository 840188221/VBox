<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// App shell: full-screen immersive home plus secondary search / mine / tool pages.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from './components/AppIcon.vue'
import HistoryPage from './pages/HistoryPage.vue'
import HomePage from './pages/HomePage.vue'
import MinePage from './pages/MinePage.vue'
import ParsePage from './pages/ParsePage.vue'
import SearchPage from './pages/SearchPage.vue'
import { getVbox } from './vbox-client'

type Route = 'home' | 'search' | 'history' | 'parse' | 'mine'

interface LocationState {
  route: Route
  vid: string
  auto: boolean
  id: string
  q: string
  start: string
  key: string
  playId: string
  playVid: string
  playStart: string
  tab: string
}

function parseLocation(): LocationState {
  const empty: LocationState = {
    route: 'home',
    vid: '',
    auto: false,
    id: '',
    q: '',
    start: '',
    key: '',
    playId: '',
    playVid: '',
    playStart: '',
    tab: '',
  }
  if (typeof location === 'undefined') return empty
  const raw = location.hash.replace(/^#\/?/, '')
  const at = raw.indexOf('?')
  const path = (at >= 0 ? raw.slice(0, at) : raw).replace(/\/+$/, '').toLowerCase()
  const query = at >= 0 ? raw.slice(at + 1) : ''
  const params = new URLSearchParams(query)
  let route: Route = 'home'
  if (path === 'search') route = 'search'
  else if (path === 'mine') route = 'mine'
  else if (path === 'history') route = 'history'
  else if (path === 'parse') route = 'parse'
  const id = params.get('id') || ''
  const isLegacyDetail = path === 'detail' || path === 'play'
  return {
    route: isLegacyDetail ? 'home' : route,
    vid: params.get('vid') || '',
    auto: params.get('auto') === '1',
    id,
    q: params.get('q') || '',
    start: params.get('start') || '',
    key: location.hash || '#/home',
    playId: isLegacyDetail
      ? id || params.get('play') || params.get('seriesId') || ''
      : params.get('play') || params.get('seriesId') || '',
    playVid: params.get('vid') || '',
    playStart: params.get('start') || '',
    tab: params.get('tab') || '',
  }
}

const vbox = getVbox()
const available = !!vbox
const current = ref<LocationState>(parseLocation())
const isHome = computed(() => current.value.route === 'home')
const subpageTitle = computed(() => {
  if (current.value.route === 'search') return '搜索短剧'
  if (current.value.route === 'mine') return '我的'
  if (current.value.route === 'history') return '历史与下载'
  if (current.value.route === 'parse') return '解析工具'
  return ''
})

function onHashChange(): void {
  current.value = parseLocation()
}

function goBack(): void {
  if (typeof location === 'undefined') return
  location.hash =
    current.value.route === 'history' || current.value.route === 'parse' ? '#/mine' : '#/home'
}

onMounted(() => {
  if (typeof window !== 'undefined') window.addEventListener('hashchange', onHashChange)
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('hashchange', onHashChange)
})
</script>

<template>
  <div class="hg-app" :class="{ 'is-home': isHome }">
    <section v-if="!available" class="hg-no-host" role="alert">
      <span class="hg-no-host-mark" aria-hidden="true">
        <AppIcon name="clapperboard" :size="30" />
      </span>
      <h1>未检测到 VBox 宿主</h1>
      <p>请在 VBox 中通过插件管理安装并打开本插件，即可使用沉浸式短剧应用。</p>
    </section>

    <template v-else>
      <HomePage
        v-if="current.route === 'home'"
        :key="current.key"
        :play-id="current.playId"
        :play-vid="current.playVid"
        :play-start="current.playStart"
        :initial-tab="current.tab"
        :request-key="current.key"
      />

      <div v-else class="hg-subpage">
        <header class="hg-subpage-bar">
          <button type="button" class="hg-subpage-back" aria-label="返回" @click="goBack">
            <AppIcon name="arrowLeft" :size="18" />
            <span>返回</span>
          </button>
          <strong>{{ subpageTitle }}</strong>
          <span class="hg-subpage-spacer"></span>
        </header>
        <div class="hg-subpage-body">
          <SearchPage
            v-if="current.route === 'search'"
            :initial-query="current.q"
            :request-key="current.key"
          />
          <MinePage v-else-if="current.route === 'mine'" />
          <HistoryPage v-else-if="current.route === 'history'" />
          <ParsePage
            v-else-if="current.route === 'parse'"
            :initial-vid="current.vid"
            :auto-resolve="current.auto"
            :request-key="current.key"
          />
        </div>
      </div>
    </template>
  </div>
</template>
