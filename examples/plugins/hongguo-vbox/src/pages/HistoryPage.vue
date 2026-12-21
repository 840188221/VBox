<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// History & downloads page (M4): local parse history, cloud watch history
// (when logged in through the host auth container) and VBox download tasks.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ElAlert,
  ElButton,
  ElEmpty,
  ElSkeleton,
  ElTabPane,
  ElTabs,
} from 'element-plus'
import AppIcon from '../components/AppIcon.vue'
import MediaCover from '../components/MediaCover.vue'
import type { HistoryEntry } from '../api/types'
import { formatHostError, formatTime } from '../format'
import {
  MAX_HISTORY,
  STORAGE_KEY,
  emptyState,
  parseStoredState,
  removeHistory,
  type HistoryItem,
  type StoredState,
} from '../history'
import { isAuthExpiredError } from '../services/account'
import { friendlyServiceError } from '../services/app-response'
import { loadRemoteHistory } from '../services/history-sync'
import { createVboxHttp, getVbox } from '../vbox-client'
import type { HttpFn } from '../protocol/types'

type HistoryTab = 'local' | 'remote' | 'downloads'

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
  storage: available && supports('storage'),
  download: available && supports('download'),
}
const http: HttpFn | null = vbox && caps.net ? createVboxHttp(vbox) : null

const activeTab = ref<HistoryTab>('local')
const activeTabModel = computed({
  get: () => activeTab.value as string,
  set: (value: string | number) => {
    const next = String(value)
    activeTab.value = next === 'remote' || next === 'downloads' ? next : 'local'
  },
})

let disposed = false

function toast(message: string, type: VBoxToastType = 'info'): void {
  if (!vbox) return
  try {
    vbox.ui.toast(message, { type, duration: 2400 })
  } catch {
    // Toast failures must never break this page.
  }
}

function clockMs(ms: number): string {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/* ---------------- local parse history ---------------- */

const localState = ref<StoredState>(emptyState())
const localLoaded = ref(false)
const localError = ref('')
const removingVid = ref('')

async function loadLocal(): Promise<void> {
  const host = vbox
  localLoaded.value = false
  localError.value = ''
  if (!host || !caps.storage) {
    localState.value = emptyState()
    localLoaded.value = true
    return
  }
  try {
    const raw = await host.storage.get<unknown>(STORAGE_KEY)
    if (disposed) return
    localState.value = parseStoredState(raw)
  } catch (failure) {
    if (!disposed) localError.value = `读取解析历史失败：${formatHostError(failure)}`
  } finally {
    if (!disposed) localLoaded.value = true
  }
}

async function persistLocal(): Promise<void> {
  const host = vbox
  if (!host || !caps.storage) return
  const snapshot: StoredState = {
    version: 1,
    history: localState.value.history.slice(0, MAX_HISTORY).map((item) => ({ ...item })),
    prefs: { ...localState.value.prefs },
  }
  try {
    await host.storage.set(STORAGE_KEY, snapshot)
  } catch (failure) {
    toast(`保存解析历史失败：${formatHostError(failure)}`, 'warning')
  }
}

async function removeLocal(item: HistoryItem): Promise<void> {
  if (removingVid.value) return
  removingVid.value = item.vid
  localState.value = {
    ...localState.value,
    history: removeHistory(localState.value.history, item.vid),
  }
  await persistLocal()
  removingVid.value = ''
  toast('已删除该条解析历史', 'info')
}

async function clearLocal(): Promise<void> {
  const host = vbox
  if (!host || !localState.value.history.length) return
  try {
    const confirmed = await host.ui.confirm({
      title: '清空解析历史',
      message: `确定要删除全部 ${localState.value.history.length} 条解析历史吗？此操作不可撤销。`,
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
    })
    if (!confirmed) return
  } catch (failure) {
    toast(`无法打开确认框：${formatHostError(failure)}`, 'warning')
    return
  }
  localState.value = { ...localState.value, history: [] }
  await persistLocal()
  toast('已清空解析历史', 'success')
}

function rerunLocal(item: HistoryItem): void {
  if (typeof location !== 'undefined') {
    location.hash = `#/parse?vid=${encodeURIComponent(item.vid)}&auto=1`
  }
}

function goParse(): void {
  if (typeof location !== 'undefined') location.hash = '#/parse'
}

/* ---------------- cloud watch history ---------------- */

const remoteEntries = ref<HistoryEntry[]>([])
const remoteLoading = ref(false)
const remoteLoaded = ref(false)
const remoteAuthChecked = ref(false)
const remoteLoggedIn = ref(false)
const remoteAuthExpired = ref(false)
const remoteError = ref('')
let remoteToken = 0

async function loadRemote(force = false): Promise<void> {
  const host = vbox
  const client = http
  if (!caps.auth || !host) {
    remoteAuthChecked.value = true
    remoteLoggedIn.value = false
    remoteLoaded.value = true
    return
  }
  if (!client || !caps.crypto) {
    remoteAuthChecked.value = true
    remoteLoaded.value = true
    remoteError.value = '当前 VBox 缺少网络或加密原语能力（net / crypto），无法读取云端观看记录。'
    return
  }
  if (remoteLoading.value && !force) return
  const token = ++remoteToken
  remoteLoading.value = true
  remoteError.value = ''
  remoteAuthExpired.value = false
  try {
    const status = await host.auth.status()
    if (disposed || token !== remoteToken) return
    remoteAuthChecked.value = true
    remoteLoggedIn.value = !!status?.loggedIn
    if (!remoteLoggedIn.value) {
      remoteEntries.value = []
      remoteLoaded.value = true
      return
    }
    const entries = await loadRemoteHistory(client, Date.now())
    if (disposed || token !== remoteToken) return
    remoteEntries.value = entries
    remoteLoaded.value = true
  } catch (failure) {
    if (disposed || token !== remoteToken) return
    remoteAuthChecked.value = true
    remoteLoaded.value = true
    if (isAuthExpiredError(failure)) {
      remoteAuthExpired.value = true
      remoteError.value = '登录状态已失效，请重新登录后再试。'
    } else {
      remoteError.value = friendlyServiceError(failure, '读取云端观看记录失败，请稍后重试。')
    }
  } finally {
    if (!disposed && token === remoteToken) remoteLoading.value = false
  }
}

function goMine(): void {
  if (typeof location !== 'undefined') location.hash = '#/mine'
}

function goDetail(seriesId: string): void {
  if (typeof location !== 'undefined') {
    location.hash = `#/detail?id=${encodeURIComponent(seriesId)}`
  }
}

function continueWatching(entry: HistoryEntry): void {
  if (typeof location === 'undefined') return
  const start = entry.positionMs > 0 ? Math.floor(entry.positionMs / 1000) : 0
  location.hash =
    `#/detail?id=${encodeURIComponent(entry.seriesId)}` +
    (entry.episodeId ? `&vid=${encodeURIComponent(entry.episodeId)}` : '') +
    (start > 0 ? `&start=${start}` : '')
}

function progressPercent(entry: HistoryEntry): number {
  if (!entry.durationMs || entry.durationMs <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((entry.positionMs / entry.durationMs) * 100)))
}

function watchEpisodeLabel(entry: HistoryEntry): string {
  const number = Math.max(1, entry.episodeIndex + 1)
  const total = entry.episodeCount > 0 ? ` / ${entry.episodeCount}` : ''
  return `第 ${number}${total} 集`
}

/* ---------------- downloads ---------------- */

const tasks = ref<VBoxDownloadTask[]>([])
const tasksLoaded = ref(false)
const tasksError = ref('')
let offDownload: (() => void) | null = null

function applyTask(task: VBoxDownloadTask): void {
  const list = tasks.value.slice()
  const index = list.findIndex((item) => item.id === task.id)
  if (index >= 0) list[index] = task
  else list.unshift(task)
  tasks.value = list.slice(0, 50)
}

async function refreshDownloads(): Promise<void> {
  const host = vbox
  if (!host || !caps.download) {
    tasksLoaded.value = true
    return
  }
  try {
    const list = await host.download.list()
    if (disposed) return
    tasks.value = list.slice(0, 50)
    tasksError.value = ''
  } catch (failure) {
    if (!disposed) tasksError.value = `读取下载任务失败：${formatHostError(failure)}`
  } finally {
    if (!disposed) tasksLoaded.value = true
  }
}

function subscribeDownloads(): void {
  const host = vbox
  if (!host || !caps.download) return
  try {
    offDownload = host.download.onChange((task) => {
      if (!disposed) applyTask(task)
    })
  } catch (failure) {
    offDownload = null
    tasksError.value = `订阅下载任务失败：${formatHostError(failure)}`
  }
}

async function downloadAction(
  action: 'pause' | 'resume' | 'cancel' | 'retry',
  task: VBoxDownloadTask,
): Promise<void> {
  const host = vbox
  if (!host) return
  try {
    if (action === 'pause') await host.download.pause(task.id)
    else if (action === 'resume') await host.download.resume(task.id)
    else if (action === 'cancel') await host.download.cancel(task.id)
    else await host.download.retry(task.id)
    await refreshDownloads()
  } catch (failure) {
    toast(`下载操作失败：${formatHostError(failure)}`, 'error')
  }
}

function taskPercent(task: VBoxDownloadTask): number {
  const percent = task.progress ? task.progress.percent : null
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 0
  return Math.max(0, Math.min(100, Math.round(percent)))
}

function taskStatusText(task: VBoxDownloadTask): string {
  const labels: Record<VBoxDownloadStatus, string> = {
    queued: '排队中',
    downloading: '下载中',
    paused: '已暂停',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  }
  const label = labels[task.status] || task.status
  if (task.status === 'downloading') return `${label} ${taskPercent(task)}%`
  if (task.status === 'failed' && task.error) return `${label}：${task.error}`
  return label
}

function formatBytes(value: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size >= 10 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

function taskProgressMeta(task: VBoxDownloadTask): string {
  const progress = task.progress
  if (!progress) return ''
  const received = formatBytes(progress.receivedBytes)
  const total = formatBytes(progress.totalBytes)
  const speed = formatBytes(progress.speedBytesPerSec)
  const parts: string[] = []
  if (received && total) parts.push(`${received} / ${total}`)
  else if (received) parts.push(received)
  if (speed && task.status === 'downloading') parts.push(`${speed}/s`)
  if (task.completedAt) parts.push(`完成于 ${formatTime(task.completedAt)}`)
  return parts.join(' · ')
}

watch(activeTab, (tab) => {
  if (tab === 'remote') void loadRemote()
})

onMounted(() => {
  void loadLocal()
  if (caps.download) {
    subscribeDownloads()
    void refreshDownloads()
  } else {
    tasksLoaded.value = true
  }
  if (activeTab.value === 'remote') void loadRemote()
})

onBeforeUnmount(() => {
  disposed = true
  remoteToken += 1
  if (offDownload) {
    try {
      offDownload()
    } catch {
      // Listener was already detached.
    }
    offDownload = null
  }
})
</script>

<template>
  <section class="history-page stack" aria-labelledby="history-heading">
    <header class="history-hero card">
      <span class="eyebrow">
        <AppIcon name="history" :size="14" />
        观看记录 · 下载队列
      </span>
      <h1 id="history-heading" class="page-title">历史与下载</h1>
      <p class="body-text feed-subtitle">
        本机解析历史只保存视频 ID 与清晰度摘要；云端观看记录需登录后读取；下载任务由 VBox 全局队列管理，关闭页面后仍会继续。
      </p>
    </header>

    <section class="card history-tabs-card">
      <ElTabs v-model="activeTabModel" class="history-tabs">
        <ElTabPane name="local">
          <template #label>
            <span>解析历史</span>
            <span class="mine-tab-count">{{ localState.history.length }}</span>
          </template>

          <div class="section-head history-pane-head">
            <p class="meta">最多保留 {{ MAX_HISTORY }} 条本机解析元数据，不保存播放地址或密钥。</p>
            <ElButton
              size="small"
              :disabled="!localState.history.length || !caps.storage"
              @click="clearLocal"
            >
              清空解析历史
            </ElButton>
          </div>

          <p v-if="!caps.storage" class="card warn-banner" role="status">
            当前 VBox 不支持存储能力（storage），解析历史无法持久化保存。
          </p>
          <p v-if="localError" class="form-error" role="alert">{{ localError }}</p>

          <section v-if="!localLoaded" class="state-card" aria-busy="true">
            <ElSkeleton animated :rows="4" />
          </section>
          <section v-else-if="!localState.history.length" class="empty-card mine-empty">
            <ElEmpty description="还没有本机解析记录">
              <ElButton type="primary" @click="goParse">
                <AppIcon name="wand" :size="16" />
                <span>去解析</span>
              </ElButton>
            </ElEmpty>
          </section>
          <ul v-else class="history-list">
            <li v-for="item in localState.history" :key="item.vid" class="history-item">
              <div class="history-main">
                <div class="row">
                  <span class="mono history-vid">{{ item.vid }}</span>
                  <span class="badge">{{ item.codecMode === 'auto' ? '自动' : item.codecMode === 'software' ? '软解兼容' : '默认' }}</span>
                  <span class="badge">类型 {{ item.contentType }}</span>
                  <span class="badge badge-accent">{{ item.count }} 个清晰度</span>
                </div>
                <p class="meta">
                  {{ formatTime(item.at) }}<template v-if="item.summary"> · {{ item.summary }}</template>
                </p>
              </div>
              <div class="row history-actions">
                <ElButton type="primary" size="small" @click="rerunLocal(item)">
                  <AppIcon name="wand" :size="14" />
                  <span>重新解析</span>
                </ElButton>
                <ElButton
                  size="small"
                  :loading="removingVid === item.vid"
                  @click="removeLocal(item)"
                >
                  删除
                </ElButton>
              </div>
            </li>
          </ul>
        </ElTabPane>

        <ElTabPane name="remote">
          <template #label>
            <span>云端观看</span>
            <span v-if="remoteEntries.length" class="mine-tab-count">{{ remoteEntries.length }}</span>
          </template>

          <div class="section-head history-pane-head">
            <p class="meta">登录后通过宿主 Cookie 容器读取云端观看进度。</p>
            <ElButton v-if="remoteLoggedIn" size="small" :loading="remoteLoading" @click="loadRemote(true)">
              <AppIcon name="refresh" :size="14" />
              <span>刷新</span>
            </ElButton>
          </div>

          <div v-if="!caps.auth" class="stack">
            <ElAlert
              type="warning"
              :closable="false"
              show-icon
              title="当前 VBox 未提供登录能力"
              description="需要支持 auth.login 的 VBox 版本才能读取云端观看记录。"
            />
          </div>

          <template v-else>
            <section v-if="(remoteLoading && !remoteLoaded) || (!remoteAuthChecked && !remoteError)" class="state-card" aria-busy="true">
              <ElSkeleton animated :rows="4" />
            </section>

            <section v-else-if="remoteError" class="state-card" role="alert">
              <ElAlert type="error" :closable="false" show-icon title="读取云端观看记录失败" :description="remoteError" />
              <div class="state-actions">
                <ElButton @click="goMine">
                  <AppIcon name="user" :size="16" />
                  <span>去登录 / 账号中心</span>
                </ElButton>
                <ElButton type="primary" @click="loadRemote(true)">
                  <AppIcon name="refresh" :size="16" />
                  <span>重试</span>
                </ElButton>
              </div>
            </section>

            <section v-else-if="!remoteLoggedIn" class="state-card login-prompt">
              <span class="placeholder-mark" aria-hidden="true">
                <AppIcon name="user" :size="26" />
              </span>
              <h2 class="section-title">登录后查看云端观看记录</h2>
              <p class="body-text">
                观看进度由红果账号同步；登录窗口由 VBox 宿主管理，Cookie 不会暴露给插件脚本。
              </p>
              <div class="state-actions">
                <ElButton type="primary" @click="goMine">
                  <AppIcon name="user" :size="16" />
                  <span>去登录</span>
                </ElButton>
              </div>
            </section>

            <section v-else-if="!remoteEntries.length" class="empty-card mine-empty">
              <ElEmpty description="暂无云端观看记录">
                <ElButton @click="loadRemote(true)">刷新</ElButton>
              </ElEmpty>
            </section>

            <ul v-else class="history-list watch-list">
              <li v-for="entry in remoteEntries" :key="`${entry.seriesId}|${entry.episodeId}`" class="history-item watch-item">
                <div class="watch-cover">
                  <MediaCover :src="entry.cover" :alt="`${entry.seriesTitle} 封面`" />
                </div>
                <div class="watch-main">
                  <div class="row">
                    <strong class="watch-title">{{ entry.seriesTitle }}</strong>
                    <span class="badge badge-accent">{{ watchEpisodeLabel(entry) }}</span>
                  </div>
                  <p class="meta">
                    观看至 {{ progressPercent(entry) }}% · {{ clockMs(entry.positionMs) }} / {{ clockMs(entry.durationMs) }} · {{ formatTime(entry.updatedAt) }}
                  </p>
                  <div class="progress-track" aria-hidden="true">
                    <div class="progress-fill" :style="{ width: progressPercent(entry) + '%' }"></div>
                  </div>
                </div>
                <div class="row history-actions">
                  <ElButton type="primary" size="small" @click="continueWatching(entry)">
                    <AppIcon name="play" :size="14" filled />
                    <span>继续观看</span>
                  </ElButton>
                  <ElButton size="small" @click="goDetail(entry.seriesId)">详情</ElButton>
                </div>
              </li>
            </ul>
          </template>
        </ElTabPane>

        <ElTabPane name="downloads">
          <template #label>
            <span>下载任务</span>
            <span v-if="tasks.length" class="mine-tab-count">{{ tasks.length }}</span>
          </template>

          <div class="section-head history-pane-head">
            <p class="meta">下载任务由 VBox 全局下载队列管理，加密清晰度由宿主按 decryptKey 解密为普通 MP4。</p>
            <ElButton size="small" :loading="!tasksLoaded" @click="refreshDownloads">
              <AppIcon name="refresh" :size="14" />
              <span>刷新</span>
            </ElButton>
          </div>

          <div v-if="!caps.download" class="stack">
            <ElAlert
              type="warning"
              :closable="false"
              show-icon
              title="当前 VBox 未提供下载能力"
              description="需要支持 download 能力与权限的 VBox 版本才能查看下载任务与进度。"
            />
          </div>

          <template v-else>
            <p v-if="tasksError" class="form-error" role="alert">{{ tasksError }}</p>

            <section v-if="!tasksLoaded" class="state-card" aria-busy="true">
              <ElSkeleton animated :rows="3" />
            </section>
            <section v-else-if="!tasks.length" class="empty-card mine-empty">
              <ElEmpty description="暂无下载任务">
                <ElButton type="primary" @click="goParse">
                  <AppIcon name="wand" :size="16" />
                  <span>去解析并下载</span>
                </ElButton>
              </ElEmpty>
            </section>
            <ul v-else class="task-list">
              <li v-for="task in tasks" :key="task.id" class="task-item">
                <div class="task-info">
                  <div class="task-title">{{ task.title }}</div>
                  <div class="meta">{{ taskStatusText(task) }}</div>
                  <div
                    class="progress-track"
                    role="progressbar"
                    aria-label="下载进度"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    :aria-valuenow="taskPercent(task)"
                  >
                    <div class="progress-fill" :style="{ width: taskPercent(task) + '%' }"></div>
                  </div>
                  <div v-if="taskProgressMeta(task)" class="meta">{{ taskProgressMeta(task) }}</div>
                </div>
                <div class="row task-actions">
                  <ElButton v-if="task.status === 'downloading'" size="small" @click="downloadAction('pause', task)">暂停</ElButton>
                  <ElButton v-if="task.status === 'paused'" size="small" @click="downloadAction('resume', task)">继续</ElButton>
                  <ElButton
                    v-if="task.status === 'downloading' || task.status === 'queued' || task.status === 'paused'"
                    size="small"
                    @click="downloadAction('cancel', task)"
                  >
                    取消
                  </ElButton>
                  <ElButton
                    v-if="task.status === 'failed' || task.status === 'cancelled'"
                    size="small"
                    @click="downloadAction('retry', task)"
                  >
                    重试
                  </ElButton>
                </div>
              </li>
            </ul>
          </template>
        </ElTabPane>
      </ElTabs>
    </section>
  </section>
</template>
