<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// "Mine" page (M3): host-managed login window, profile/stats, favorites and
// likes lists with pagination and unfavorite/unlike actions.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElSkeleton,
  ElSkeletonItem,
  ElTabPane,
  ElTabs,
  ElTag,
} from 'element-plus'
import AppIcon from '../components/AppIcon.vue'
import MediaCover from '../components/MediaCover.vue'
import { LOGIN_READY_COOKIE, LOGIN_URL } from '../api/endpoints'
import type { FavoriteItem, LikeItem, UserProfile, UserStats } from '../api/types'
import { formatCount, formatHostError, formatTime } from '../format'
import {
  isAuthExpiredError,
  loadFavorites,
  loadLikes,
  loadProfile,
  loadStats,
  setFavorite,
  setSeriesLike,
} from '../services/account'
import { friendlyServiceError } from '../services/app-response'
import { createVboxHttp, getVbox } from '../vbox-client'
import type { HttpFn } from '../protocol/types'

const vbox = getVbox()
const available = !!vbox

function supports(capability: string): boolean {
  if (!vbox) return false
  try {
    return vbox.supports(capability)
  } catch {
    return false
  }
}

const caps = {
  net: available && supports('net'),
  crypto: available && !!vbox?.crypto && supports('crypto'),
  auth: available && supports('auth.login') && !!vbox?.auth,
}
const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null
const ready = computed(() => !!http && caps.crypto && caps.auth)

const checking = ref(true)
const loggedIn = ref(false)
const loginBusy = ref(false)
const loggingOut = ref(false)
const statusError = ref('')
const authExpired = ref(false)

const profile = ref<UserProfile | null>(null)
const stats = ref<UserStats | null>(null)
const favorites = ref<FavoriteItem[]>([])
const likes = ref<LikeItem[]>([])
const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const statsError = ref('')
const favoritesError = ref('')
const likesError = ref('')
const likesLoading = ref(false)
const likesMore = ref(false)
const likesNextOffset = ref(0)
const busyFavorite = ref('')
const busyLike = ref('')
const activeList = ref<'favorites' | 'likes'>('favorites')
const activeListModel = computed({
  get: () => activeList.value as string,
  set: (value: string | number) => {
    activeList.value = String(value) === 'likes' ? 'likes' : 'favorites'
  },
})

const statItems = computed(() => [
  { label: '关注', value: stats.value?.follows ?? null },
  { label: '粉丝', value: stats.value?.fans ?? null },
  { label: '获赞', value: stats.value?.likes ?? null },
])

let disposed = false
let accountToken = 0

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break the account flow.
  }
}

function statText(value: number | null): string {
  return typeof value === 'number' && Number.isFinite(value) ? formatCount(value) : '—'
}

function accountError(failure: unknown, fallback: string): string {
  if (isAuthExpiredError(failure)) return '登录状态已失效，请重新登录后再试。'
  return friendlyServiceError(failure, fallback)
}

function goHome(): void {
  if (typeof location !== 'undefined') location.hash = '#/home'
}

function goParse(): void {
  if (typeof location !== 'undefined') location.hash = '#/parse'
}

function goPlay(seriesId: string): void {
  if (typeof location === 'undefined') return
  location.hash = `#/home?play=${encodeURIComponent(seriesId)}`
}

function goHistory(): void {
  if (typeof location !== 'undefined') location.hash = '#/history'
}

async function refreshStatus(): Promise<void> {
  const host = vbox
  if (!host || !caps.auth) {
    checking.value = false
    return
  }
  try {
    const status = await host.auth.status()
    if (disposed) return
    loggedIn.value = !!status?.loggedIn
    statusError.value = ''
  } catch (failure) {
    if (disposed) return
    loggedIn.value = false
    statusError.value = `读取登录状态失败：${formatHostError(failure)}`
  } finally {
    if (!disposed) checking.value = false
  }
}

async function refreshAccount(): Promise<void> {
  const client = http
  if (!client || !caps.crypto) {
    error.value = '当前 VBox 缺少网络或加密原语能力（net / crypto），无法读取账号数据。'
    loaded.value = true
    loading.value = false
    return
  }
  const token = ++accountToken
  loading.value = true
  loaded.value = false
  error.value = ''
  statsError.value = ''
  favoritesError.value = ''
  likesError.value = ''
  authExpired.value = false
  profile.value = null
  stats.value = null
  favorites.value = []
  likes.value = []
  likesMore.value = false
  likesNextOffset.value = 0
  const now = Date.now()
  try {
    const [profileResult, statsResult, favoritesResult, likesResult] = await Promise.allSettled([
      loadProfile(client, now),
      loadStats(client, now),
      loadFavorites(client, now),
      loadLikes(client, 0, 50, now),
    ])
    if (disposed || token !== accountToken) return
    if (profileResult.status === 'fulfilled') {
      profile.value = profileResult.value
    } else {
      error.value = accountError(profileResult.reason, '读取账号资料失败，请稍后重试。')
      if (isAuthExpiredError(profileResult.reason)) authExpired.value = true
    }
    if (statsResult.status === 'fulfilled') {
      stats.value = statsResult.value
    } else {
      statsError.value = accountError(statsResult.reason, '读取账号统计失败。')
    }
    if (favoritesResult.status === 'fulfilled') {
      favorites.value = favoritesResult.value
    } else {
      favoritesError.value = accountError(favoritesResult.reason, '读取收藏列表失败，请稍后重试。')
    }
    if (likesResult.status === 'fulfilled') {
      likes.value = likesResult.value.items
      likesMore.value = likesResult.value.hasMore
      likesNextOffset.value = likesResult.value.nextOffset
    } else {
      likesError.value = accountError(likesResult.reason, '读取点赞列表失败，请稍后重试。')
    }
    loaded.value = true
  } finally {
    if (!disposed && token === accountToken) loading.value = false
  }
}

async function init(): Promise<void> {
  if (!caps.auth) {
    checking.value = false
    return
  }
  await refreshStatus()
  if (disposed) return
  if (loggedIn.value && ready.value) await refreshAccount()
}

async function login(): Promise<void> {
  const host = vbox
  if (!host || !caps.auth || loginBusy.value) return
  loginBusy.value = true
  statusError.value = ''
  authExpired.value = false
  try {
    const result = await host.auth.openLogin({
      url: LOGIN_URL,
      readyCookie: LOGIN_READY_COOKIE,
      timeoutSecs: 180,
    })
    if (disposed) return
    if (result && result.success) {
      loggedIn.value = true
      toast('登录成功', 'success')
      await refreshAccount()
    } else {
      toast('未完成登录，可稍后重试', 'info')
    }
  } catch (failure) {
    if (disposed) return
    statusError.value = `登录失败：${formatHostError(failure)}`
    toast(`登录失败：${formatHostError(failure)}`, 'error')
  } finally {
    if (!disposed) loginBusy.value = false
  }
}

async function logout(): Promise<void> {
  const host = vbox
  if (!host || !caps.auth || loggingOut.value) return
  try {
    const confirmed = await host.ui.confirm({
      title: '退出登录',
      message: '退出后将清空本插件在 VBox 中保存的登录 Cookie，收藏与点赞需重新登录后查看。',
      confirmText: '退出登录',
      cancelText: '取消',
      danger: true,
    })
    if (!confirmed) return
  } catch (failure) {
    toast(`无法打开确认框：${formatHostError(failure)}`, 'warning')
    return
  }
  loggingOut.value = true
  try {
    await host.auth.logout()
    if (disposed) return
    loggedIn.value = false
    profile.value = null
    stats.value = null
    favorites.value = []
    likes.value = []
    loaded.value = false
    error.value = ''
    statsError.value = ''
    favoritesError.value = ''
    likesError.value = ''
    authExpired.value = false
    toast('已退出登录', 'success')
  } catch (failure) {
    toast(`退出登录失败：${formatHostError(failure)}`, 'error')
  } finally {
    if (!disposed) loggingOut.value = false
  }
}

async function loadMoreLikes(): Promise<void> {
  const host = http
  if (!host || !caps.crypto || likesLoading.value || !likesMore.value) return
  likesLoading.value = true
  likesError.value = ''
  try {
    const page = await loadLikes(host, likesNextOffset.value, 50, Date.now())
    if (disposed) return
    const seen = new Set(likes.value.map((item) => item.id))
    for (const item of page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      likes.value.push(item)
    }
    likesMore.value =
      page.hasMore && page.nextOffset > likesNextOffset.value && page.items.length > 0
    likesNextOffset.value = page.nextOffset
  } catch (failure) {
    if (!disposed) likesError.value = accountError(failure, '加载更多点赞失败，请稍后重试。')
  } finally {
    if (!disposed) likesLoading.value = false
  }
}

async function unfavorite(item: FavoriteItem): Promise<void> {
  const host = vbox
  const client = http
  if (!host || !client || busyFavorite.value) return
  try {
    const confirmed = await host.ui.confirm({
      title: '取消收藏',
      message: `确定要取消收藏《${item.title}》吗？`,
      confirmText: '取消收藏',
      cancelText: '保留',
      danger: true,
    })
    if (!confirmed) return
  } catch (failure) {
    toast(`无法打开确认框：${formatHostError(failure)}`, 'warning')
    return
  }
  busyFavorite.value = item.id
  try {
    await setFavorite(client, item.id, false, Date.now())
    if (disposed) return
    favorites.value = favorites.value.filter((entry) => entry.id !== item.id)
    toast('已取消收藏', 'success')
  } catch (failure) {
    if (!disposed) toast(`取消收藏失败：${accountError(failure, '请稍后重试')}`, 'error')
  } finally {
    if (!disposed) busyFavorite.value = ''
  }
}

async function unlike(item: LikeItem): Promise<void> {
  const host = vbox
  const client = http
  if (!host || !client || busyLike.value) return
  busyLike.value = item.id
  try {
    await setSeriesLike(client, { seriesId: item.id, liked: false }, Date.now())
    if (disposed) return
    likes.value = likes.value.filter((entry) => entry.id !== item.id)
    toast('已取消点赞', 'success')
  } catch (failure) {
    if (!disposed) toast(`取消点赞失败：${accountError(failure, '请稍后重试')}`, 'error')
  } finally {
    if (!disposed) busyLike.value = ''
  }
}

onMounted(() => {
  void init()
})

onBeforeUnmount(() => {
  disposed = true
  accountToken += 1
})
</script>

<template>
  <section class="mine-page stack" aria-labelledby="mine-heading">
    <header class="mine-hero card">
      <span class="eyebrow">
        <AppIcon name="user" :size="14" />
        个人中心
      </span>
      <h1 id="mine-heading" class="page-title">我的</h1>
      <p class="body-text feed-subtitle">
        登录后可同步账号资料、我的收藏与最近点赞；登录由 VBox 宿主窗口完成，本插件不读取或保存 Cookie 与令牌。
      </p>
      <div class="row hg-tool-links">
        <ElButton @click="goHome">
          <AppIcon name="clapperboard" :size="15" />
          <span>去首页看短剧</span>
        </ElButton>
        <ElButton @click="goHistory">
          <AppIcon name="history" :size="15" />
          <span>历史与下载</span>
        </ElButton>
        <ElButton @click="goParse">
          <AppIcon name="wand" :size="15" />
          <span>解析工具</span>
        </ElButton>
      </div>
    </header>

    <div v-if="!caps.auth" class="stack">
      <ElAlert
        type="warning"
        :closable="false"
        show-icon
        title="当前 VBox 未提供登录能力"
        description="需要支持 auth.login 的 VBox 版本才能打开宿主隔离的登录窗口；仍可继续使用首页、搜索、解析与历史功能。"
      />
    </div>

    <div v-else-if="!caps.net || !caps.crypto" class="stack">
      <ElAlert
        type="warning"
        :closable="false"
        show-icon
        title="缺少网络或加密原语能力"
        description="读取账号资料、收藏与点赞需要 net 与 vbox.crypto（签名请求）能力，请检查插件权限或升级 VBox。"
      />
    </div>

    <template v-else>
      <section v-if="checking" class="card state-card" aria-busy="true" aria-label="正在检查登录状态">
        <ElSkeleton animated :rows="3" />
      </section>

      <template v-else-if="!loggedIn">
        <section class="card login-card">
          <span class="placeholder-mark" aria-hidden="true">
            <AppIcon name="user" :size="26" />
          </span>
          <div class="login-copy">
            <h2 class="section-title">登录红果短剧</h2>
            <p class="body-text">
              点击下方按钮打开 VBox 托管的登录窗口。登录成功后 Cookie 仅保存在宿主隔离容器中，由宿主按清单
              <code class="mono">auth.cookieBridge</code> 规则自动桥接给 App 接口。
            </p>
            <ul class="placeholder-list login-list">
              <li><AppIcon name="check" :size="15" /><span>同步账号昵称、头像与关注 / 粉丝 / 获赞统计</span></li>
              <li><AppIcon name="check" :size="15" /><span>查看并管理我的收藏与最近点赞</span></li>
              <li><AppIcon name="check" :size="15" /><span>退出登录时清空本插件在 VBox 中的 Cookie 容器</span></li>
            </ul>
            <div class="login-actions">
              <ElButton type="primary" class="login-btn" :loading="loginBusy" @click="login">
                <AppIcon v-if="!loginBusy" name="user" :size="16" />
                <span>{{ loginBusy ? '等待登录窗口…' : '登录红果短剧' }}</span>
              </ElButton>
              <ElButton @click="goParse">
                <AppIcon name="wand" :size="16" />
                <span>按视频 ID 解析</span>
              </ElButton>
            </div>
          </div>
        </section>
        <p v-if="statusError" class="form-error" role="alert">{{ statusError }}</p>
      </template>

      <template v-else>
        <section v-if="loading" class="card state-card" aria-busy="true" aria-label="正在读取账号数据">
          <ElSkeleton animated>
            <template #template>
              <div class="profile-skeleton">
                <ElSkeletonItem variant="image" class="profile-skeleton-avatar" />
                <div class="profile-skeleton-body">
                  <ElSkeletonItem variant="h3" style="width: 36%" />
                  <ElSkeletonItem variant="text" style="width: 58%" />
                  <ElSkeletonItem variant="text" style="width: 46%" />
                </div>
              </div>
            </template>
          </ElSkeleton>
        </section>

        <template v-else-if="loaded">
          <section v-if="error && !profile" class="card state-card" role="alert">
            <ElAlert
              type="error"
              :closable="false"
              show-icon
              title="读取账号信息失败"
              :description="error"
            />
            <div class="state-actions">
              <ElButton type="primary" @click="refreshAccount">
                <AppIcon name="refresh" :size="16" />
                <span>重试</span>
              </ElButton>
              <ElButton v-if="authExpired" :loading="loginBusy" @click="login">重新登录</ElButton>
              <ElButton :loading="loggingOut" @click="logout">退出登录</ElButton>
            </div>
          </section>

          <template v-else-if="profile">
            <section class="card profile-card">
              <div class="profile-main">
                <div class="profile-avatar">
                  <MediaCover
                    :src="profile.avatarUrl"
                    :alt="`${profile.nickname} 头像`"
                    ratio="1 / 1"
                    icon="user"
                  />
                </div>
                <div class="profile-info">
                  <span class="eyebrow">
                    <AppIcon name="user" :size="14" />
                    账号资料
                  </span>
                  <h2 class="profile-name">{{ profile.nickname }}</h2>
                  <p class="meta">
                    <template v-if="profile.id">用户 ID <code class="mono">{{ profile.id }}</code> · </template>
                    已通过 VBox 登录窗口登录
                  </p>
                  <p v-if="stats?.signature" class="profile-sign">{{ stats.signature }}</p>
                </div>
                <div class="profile-actions">
                  <ElButton :loading="loggingOut" @click="logout">退出登录</ElButton>
                  <ElButton @click="refreshAccount">
                    <AppIcon name="refresh" :size="16" />
                    <span>刷新</span>
                  </ElButton>
                </div>
              </div>
              <div class="profile-stats" aria-label="账号统计">
                <div v-for="item in statItems" :key="item.label" class="profile-stat">
                  <strong>{{ statText(item.value) }}</strong>
                  <span class="meta">{{ item.label }}</span>
                </div>
              </div>
              <p v-if="statsError" class="meta" role="status">{{ statsError }}</p>
            </section>

            <section class="card mine-lists">
              <ElTabs v-model="activeListModel" class="mine-tabs">
                <ElTabPane name="favorites">
                  <template #label>
                    <span>我的收藏</span>
                    <span class="mine-tab-count">{{ favorites.length }}</span>
                  </template>
                  <p v-if="favoritesError" class="form-error" role="alert">
                    {{ favoritesError }}
                  </p>
                  <div v-if="favoritesError" class="state-actions mine-retry">
                    <ElButton size="small" @click="refreshAccount">重试</ElButton>
                  </div>
                  <div v-else-if="!favorites.length" class="mine-empty">
                    <ElEmpty description="还没有收藏的短剧">
                      <ElButton @click="goHome">去首页看看</ElButton>
                    </ElEmpty>
                  </div>
                  <div v-else class="mine-grid">
                    <article v-for="item in favorites" :key="item.id" class="mine-card">
                      <div class="mine-cover">
                        <MediaCover :src="item.cover" :alt="`${item.title} 封面`" />
                      </div>
                      <div class="mine-body">
                        <div class="mine-title-row">
                          <h3 class="mine-title">{{ item.title }}</h3>
                          <ElTag v-if="item.badge" size="small" effect="dark" round class="feed-badge">
                            {{ item.badge }}
                          </ElTag>
                        </div>
                        <p class="mine-desc">{{ item.description || '暂无简介，进入详情查看剧集信息。' }}</p>
                        <p class="meta">收藏于 {{ formatTime(item.collectedAt) }}</p>
                        <div class="mine-actions">
                          <ElButton type="primary" size="small" @click="goPlay(item.id)">
                            <AppIcon name="arrowRight" :size="14" />
                            <span>查看详情</span>
                          </ElButton>
                          <ElButton
                            size="small"
                            :loading="busyFavorite === item.id"
                            @click="unfavorite(item)"
                          >
                            取消收藏
                          </ElButton>
                        </div>
                      </div>
                    </article>
                  </div>
                </ElTabPane>

                <ElTabPane name="likes">
                  <template #label>
                    <span>最近点赞</span>
                    <span class="mine-tab-count">{{ likes.length }}</span>
                  </template>
                  <p v-if="likesError" class="form-error" role="alert">{{ likesError }}</p>
                  <div v-if="!likes.length && likesError" class="state-actions mine-retry">
                    <ElButton size="small" @click="refreshAccount">重试</ElButton>
                  </div>
                  <div v-else-if="!likes.length" class="mine-empty">
                    <ElEmpty description="还没有点赞的短剧">
                      <ElButton @click="goHome">去首页看看</ElButton>
                    </ElEmpty>
                  </div>
                  <template v-else>
                    <div class="mine-grid">
                      <article v-for="item in likes" :key="item.id" class="mine-card">
                        <div class="mine-cover">
                          <MediaCover :src="item.cover" :alt="`${item.title} 封面`" />
                        </div>
                        <div class="mine-body">
                          <div class="mine-title-row">
                            <h3 class="mine-title">{{ item.title }}</h3>
                            <ElTag v-if="item.badge" size="small" effect="dark" round class="feed-badge">
                              {{ item.badge }}
                            </ElTag>
                          </div>
                          <p class="mine-desc">{{ item.description || '暂无简介，进入详情查看剧集信息。' }}</p>
                          <p class="meta">点赞于 {{ formatTime(item.likedAt) }}</p>
                          <div class="mine-actions">
                            <ElButton type="primary" size="small" @click="goPlay(item.id)">
                              <AppIcon name="arrowRight" :size="14" />
                              <span>查看详情</span>
                            </ElButton>
                            <ElButton
                              size="small"
                              :loading="busyLike === item.id"
                              @click="unlike(item)"
                            >
                              取消点赞
                            </ElButton>
                          </div>
                        </div>
                      </article>
                    </div>
                    <div v-if="likesMore" class="mine-more">
                      <ElButton class="feed-more-btn" :loading="likesLoading" @click="loadMoreLikes">
                        {{ likesLoading ? '加载中…' : '加载更多点赞' }}
                      </ElButton>
                    </div>
                  </template>
                </ElTabPane>
              </ElTabs>
            </section>
          </template>
        </template>
      </template>
    </template>
  </section>
</template>
