<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// App shell for the Hongguo VBox plugin: hash routing + top/bottom navigation.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from './components/AppIcon.vue'
import DetailPage from './pages/DetailPage.vue'
import HistoryPage from './pages/HistoryPage.vue'
import HomePage from './pages/HomePage.vue'
import ParsePage from './pages/ParsePage.vue'
import SearchPage from './pages/SearchPage.vue'
import MinePage from './pages/MinePage.vue'
import { getVbox } from './vbox-client'

type Route = 'home' | 'search' | 'detail' | 'parse' | 'history' | 'mine'

interface LocationState {
  route: Route
  vid: string
  auto: boolean
  id: string
  q: string
  start: string
  key: string
}

const NAV: Array<{ route: Route; label: string; icon: string }> = [
  { route: 'home', label: '首页', icon: 'home' },
  { route: 'search', label: '搜索', icon: 'search' },
  { route: 'parse', label: '解析', icon: 'wand' },
  { route: 'history', label: '历史', icon: 'history' },
  { route: 'mine', label: '我的', icon: 'user' },
]

function parseLocation(): LocationState {
  if (typeof location === 'undefined') {
    return { route: 'home', vid: '', auto: false, id: '', q: '', start: '', key: '' }
  }
  const raw = location.hash.replace(/^#\/?/, '')
  const at = raw.indexOf('?')
  const path = (at >= 0 ? raw.slice(0, at) : raw).replace(/\/+$/, '').toLowerCase()
  const query = at >= 0 ? raw.slice(at + 1) : ''
  let route: Route = 'home'
  if (path === 'search') route = 'search'
  else if (path === 'detail') route = 'detail'
  else if (path === 'parse') route = 'parse'
  else if (path === 'history') route = 'history'
  else if (path === 'mine') route = 'mine'
  const params = new URLSearchParams(query)
  return {
    route,
    vid: params.get('vid') || '',
    auto: params.get('auto') === '1',
    id: params.get('id') || '',
    q: params.get('q') || '',
    start: params.get('start') || '',
    key: location.hash,
  }
}

const vbox = getVbox()
const available = !!vbox
const appInfo = vbox ? vbox.app : null
const appName = appInfo && appInfo.name ? appInfo.name : '红果短剧'
const appVersion = appInfo && appInfo.version ? appInfo.version : '1.0.0'
const current = ref<LocationState>(parseLocation())
const activeNav = computed<Route>(() => (current.value.route === 'detail' ? 'search' : current.value.route))

function onHashChange(): void {
  current.value = parseLocation()
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0)
  }
}

onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
})
</script>

<template>
  <div class="hg-shell">
    <header class="shell-header">
      <a class="shell-brand" href="#/home" aria-label="返回红果短剧首页">
        <span class="brand-mark" aria-hidden="true">
          <AppIcon name="clapperboard" :size="22" />
        </span>
        <span class="shell-brand-text">
          <strong>{{ appName }}</strong>
          <small>精选短剧 · 即点即看</small>
        </span>
      </a>
      <nav v-if="available" class="shell-nav" aria-label="主导航">
        <a
          v-for="item in NAV"
          :key="item.route"
          class="shell-nav-link"
          :class="{ 'is-active': activeNav === item.route }"
          :href="'#/' + item.route"
          :aria-current="activeNav === item.route ? 'page' : undefined"
        >
          <AppIcon :name="item.icon" :size="19" />
          <span>{{ item.label }}</span>
        </a>
      </nav>
    </header>

    <main id="hg-main" class="shell-main" tabindex="-1">
      <section v-if="!available" class="card missing-host" role="alert">
        <span class="missing-host-mark" aria-hidden="true">
          <AppIcon name="alert" :size="28" />
        </span>
        <h1 class="page-title">未检测到 VBox 宿主</h1>
        <p class="body-text">
          请在 VBox 中安装并打开此插件。插件依赖宿主注入的 <code class="mono">window.vbox</code>
          接口，不会直接访问网络或浏览器存储。
        </p>
      </section>

      <template v-else>
        <HomePage v-if="current.route === 'home'" />
        <SearchPage
          v-else-if="current.route === 'search'"
          :initial-query="current.q"
          :request-key="current.key"
        />
        <DetailPage
          v-else-if="current.route === 'detail'"
          :series-id="current.id"
          :initial-vid="current.vid"
          :start="current.start"
          :request-key="current.key"
        />
        <HistoryPage v-else-if="current.route === 'history'" />
        <ParsePage
          v-else-if="current.route === 'parse'"
          :initial-vid="current.vid"
          :auto-resolve="current.auto"
          :request-key="current.key"
        />
        <MinePage v-else />
      </template>
    </main>

    <footer v-if="available" class="shell-footer">
      <span>{{ appName }} v{{ appVersion }}</span>
      <span v-if="appInfo">SDK {{ appInfo.sdkVersion }} · VBox {{ appInfo.hostVersion || '未知' }}</span>
      <span v-if="appInfo && appInfo.isDev" class="badge">开发模式</span>
    </footer>
  </div>
</template>
