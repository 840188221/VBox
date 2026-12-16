<!-- 设置页 · 订阅管理分区（frontend-design.md §6.8）：迁移旧 Settings.vue 的全部订阅行为 -->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import SolarIcon from '@/components/SolarIcon.vue'
import HintBar from '@/components/HintBar.vue'
import * as api from '@/api'
import { useConfigStore } from '@/store/config'
import { useUiStore } from '@/store/ui'
import { describeSiteStats } from '@/utils/siteSupport'
import type { ConfigLine, JvmPrepareSnapshot, SiteStats, Subscription } from '@/types'

const store = useConfigStore()
const ui = useUiStore()

/** 当前线路的源能力统计（本机 / jar / Python / 未适配） */
const activeStats = computed<SiteStats>(() => store.siteStats)
/** 当前线路没有本机可用源（Python 未就绪等） */
const activeLineNoLocal = computed(
  () => activeStats.value.total > 0 && activeStats.value.local === 0,
)

/** 某条线路的源能力文案（未切换过的线路没有缓存，提示切换后再统计） */
function statsTextOf(lineUrl: string): string {
  const stats = store.lineStatsOf(lineUrl)
  return stats ? describeSiteStats(stats) : '切换后统计源能力'
}

/** 已知该线路没有本机可用源（纯 jar / jar+未适配）→ 文案标警示色 */
function lineNoLocal(lineUrl: string): boolean {
  const stats = store.lineStatsOf(lineUrl)
  return Boolean(stats && stats.total > 0 && stats.local === 0)
}

/** 「重新加载启用源」按钮的加载态（调用 reload_enabled，默认强制刷新） */
const reloading = ref(false)
/** 添加 / 编辑共用同一个对话框；editingOldUrl 只在编辑时有值 */
const dialogOpen = ref(false)
const dialogMode = ref<'add' | 'edit'>('add')
const editingOldUrl = ref<string | null>(null)
const editName = ref('')
const editUrl = ref('')
const savingEdit = ref(false)
const dialogTitle = computed(() => (dialogMode.value === 'add' ? '添加订阅' : '编辑订阅'))
const canSubmitDialog = computed(
  () => editName.value.trim().length > 0 && editUrl.value.trim().length > 0,
)
/** 当前展开的订阅行（按订阅 URL 记录） */
const openRows = ref<Set<string>>(new Set())

/* ---------------- 导入 / 导出 / 定时刷新 / 编辑 ---------------- */

const importing = ref(false)
const exporting = ref(false)
const savingRefresh = ref(false)
const REFRESH_OPTIONS = [
  { value: 0, label: '关闭' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 60 分钟' },
  { value: 180, label: '每 3 小时' },
]

async function onImport() {
  if (importing.value) return
  importing.value = true
  try {
    await store.importSubscriptionsFromFile()
  } finally {
    importing.value = false
  }
}

async function onExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    await store.exportSubscriptionsToFile()
  } finally {
    exporting.value = false
  }
}

async function onRefreshChange(value: string | number) {
  if (savingRefresh.value) return
  savingRefresh.value = true
  try {
    await store.setRefreshMinutes(Number(value) || 0)
  } finally {
    savingRefresh.value = false
  }
}

function openAdd() {
  dialogMode.value = 'add'
  editingOldUrl.value = null
  editName.value = ''
  editUrl.value = ''
  dialogOpen.value = true
}

function openEdit(sub: Subscription) {
  dialogMode.value = 'edit'
  editingOldUrl.value = sub.url
  editName.value = sub.name
  editUrl.value = sub.url
  dialogOpen.value = true
}

function closeDialog() {
  dialogOpen.value = false
  editingOldUrl.value = null
}

/** 添加 / 保存编辑：成功后关闭对话框，失败保留输入（错误提示由 store 统一 toast） */
async function onSubmitDialog() {
  if (!canSubmitDialog.value || savingEdit.value) return
  savingEdit.value = true
  try {
    if (dialogMode.value === 'add') {
      const u = editUrl.value.trim()
      await store.addSubscription(editName.value.trim(), u)
      if (store.subscriptions.some((sub) => sub.url === u)) closeDialog()
    } else if (editingOldUrl.value) {
      await store.updateSubscription(editingOldUrl.value, editName.value, editUrl.value)
      closeDialog()
    }
  } catch {
    // 错误提示已由 store 统一 toast；保留对话框便于修改
  } finally {
    savingEdit.value = false
  }
}

/** 单条订阅的更多菜单：编辑 / 删除 */
function onSubCommand(command: string | number | object, sub: Subscription) {
  if (command === 'edit') openEdit(sub)
  else if (command === 'remove') void onRemove(sub)
}

function isRowOpen(sub: Subscription): boolean {
  return openRows.value.has(sub.url)
}

/** 展开 / 收起订阅详情；首次展开时补拉线路列表 */
async function toggleRow(sub: Subscription) {
  const next = new Set(openRows.value)
  if (next.has(sub.url)) {
    next.delete(sub.url)
    openRows.value = next
    return
  }
  next.add(sub.url)
  openRows.value = next
  if (!store.addressGroups[sub.url]) {
    await store.toggleExpand(sub.name, sub.url)
  }
}

/** 线路所属订阅 URL（传给后端 set_enabled，保持多仓 kind=multi + sourceUrl） */
function sourceOf(lineUrl: string): string | undefined {
  for (const sub of store.subscriptions) {
    if (sub.url === lineUrl) return sub.url
    const group = store.addressGroups[sub.url]
    if (group?.lines.some((line) => line.url === lineUrl)) return sub.url
  }
  return store.sourceUrl || store.loaded?.sourceUrl || undefined
}

/** 地址 el-radio 单选 → 启用该线路（带所属订阅 sourceUrl） */
function onAddressChange(val: string | number | boolean | undefined) {
  if (typeof val === 'string' && val && val !== store.enabled) {
    void store.setEnabled(val, sourceOf(val))
  }
}

/** 取某订阅的线路列表（get_addresses 的 lines；未展开时为空） */
function addressesOf(sub: Subscription): ConfigLine[] {
  return store.addressGroups[sub.url]?.lines ?? []
}

/** 是否多仓：多仓展开后显示线路列表，单仓直接显示当前线路信息 */
function isMulti(sub: Subscription): boolean {
  return store.addressGroups[sub.url]?.kind === 'multi'
}

/** 当前启用线路是否属于该订阅（单仓含自身；多仓含任一子线路 / sourceUrl 匹配） */
function isSubActive(sub: Subscription): boolean {
  if (store.enabled === sub.url) return true
  if (store.sourceUrl === sub.url) return true
  if (store.addressGroups[sub.url]?.lines.some((line) => line.url === store.enabled)) return true
  return store.loaded?.input === sub.url
}

/** 删除订阅：二次确认后才真正删除 */
async function onRemove(sub: Subscription) {
  try {
    await ElMessageBox.confirm(
      `删除订阅「${sub.name}」后，其下地址将不可用。确认删除？`,
      '删除订阅',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' },
    )
    await store.removeSubscription(sub.url)
  } catch {
    /* 用户取消，或删除失败（失败已由 store 提示） */
  }
}

/** 重新加载当前启用源（reload_enabled + 强制刷新） */
async function onReload() {
  if (reloading.value || !store.enabled) return
  reloading.value = true
  try {
    await store.reload(true)
  } finally {
    reloading.value = false
  }
}

/* ---------------- 当前线路的 jar 准备（按 jar 去重，转换缓存复用） ---------------- */

const prepareSnapshot = ref<JvmPrepareSnapshot | null>(null)
const preparing = ref(false)
let prepareTimer: number | undefined

/** 当前配置里的 jar 站点（type=3 且带 jar 字段） */
const jarSites = computed(() =>
  store.sites.filter((site) => site.type === 3 && (site.jar ?? '').trim() !== ''),
)
/** 按 jar 字段去重后的数量（后端用 JarSpec 缓存键去重，这里用于未准备时先给出预期值） */
const distinctJarCount = computed(
  () => new Set(jarSites.value.map((site) => (site.jar ?? '').trim())).size,
)

const prepareSites = computed(() => prepareSnapshot.value?.sites || jarSites.value.length)
const prepareTotal = computed(() => prepareSnapshot.value?.total || distinctJarCount.value)

const preparePercent = computed(() => {
  const snap = prepareSnapshot.value
  if (!snap || !snap.total) return 0
  return Math.min(100, Math.round((snap.finished / snap.total) * 100))
})

function formatMs(ms: number): string {
  if (!ms) return '0 ms'
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

function stageText(it: JvmPrepareSnapshot['jars'][number]): string {
  if (it.done) {
    if (!it.ok) return '准备失败'
    return it.cached ? '已就绪（转换缓存复用）' : '已转换并预热'
  }
  switch (it.stage) {
    case 'pending':
      return '排队中'
    case 'download':
      return '下载 jar'
    case 'convert':
      return '转换 class（dex → jar）'
    case 'convert-cached':
      return '转换缓存命中'
    case 'warm':
      return '预热宿主（首次解密较慢）'
    case 'payload':
      return '安装加固壳载荷'
    default:
      return it.stage
  }
}

function stageIconName(it: JvmPrepareSnapshot['jars'][number]) {
  if (it.done) return it.ok ? 'check-circle' : 'close-circle'
  // 进行中的行统一用「刷新」图标旋转；下载 / 转换 / 预热等阶段由右侧文字说明。
  // 不要把下载、齿轮、播放、盒子这类语义图标旋转起来。
  if (prepareSnapshot.value?.running && it.stage !== 'pending') return 'refresh'
  return 'clock-circle'
}

function rowState(it: JvmPrepareSnapshot['jars'][number]): string {
  if (it.done) return it.ok ? 'is-ok' : 'is-error'
  if (prepareSnapshot.value?.running && it.stage !== 'pending') return 'is-running'
  return 'is-pending'
}

async function loadPrepareProgress() {
  if (api.demoMode || !store.enabled) return
  try {
    prepareSnapshot.value = await api.jvmPrepareProgress()
  } catch {
    // 进度是增强信息，失败不影响订阅管理
  }
}

/** 手动准备当前线路的 jar（与配置加载后的自动准备同一流程，幂等）。 */
async function onPrepare() {
  if (preparing.value || !store.enabled) return
  preparing.value = true
  try {
    await api.jvmPrepare()
    await loadPrepareProgress()
    const snap = prepareSnapshot.value
    const total = snap?.total ?? 0
    const ok = snap?.jars.filter((it) => it.ok).length ?? 0
    ui.notify(`jar 准备完成：${ok}/${total} 只（转换 ${snap?.converted ?? 0} · 复用 ${snap?.reused ?? 0}）`, 'success')
  } catch (e) {
    ui.notify('jar 准备失败：' + api.formatError(e), 'error')
  } finally {
    preparing.value = false
  }
}

/** 切换线路后：先清掉上一条线路的结果，等新线路的后台准备推进。 */
watch(
  () => store.activeLine,
  () => {
    prepareSnapshot.value = null
    void loadPrepareProgress()
  },
)

/** 直达设置页时由本组件兜底初始化（store.init 内部有 loading/initialized 幂等保护） */
onMounted(() => {
  if (!store.initialized && !store.loading) void store.init()
  void loadPrepareProgress()
  // 准备任务通常 10~60s：800ms 轮询能看清「下载 → 转换 → 预热 → 载荷」的推进。
  prepareTimer = window.setInterval(() => void loadPrepareProgress(), 800)
})

onUnmounted(() => {
  if (prepareTimer) window.clearInterval(prepareTimer)
})
</script>

<template>
  <section
    class="settings-section"
    aria-labelledby="settings-subscription"
  >
    <HintBar v-if="store.demoMode">
      浏览器演示模式：以下订阅与地址均为演示数据，不会读写本地配置。
    </HintBar>
    <HintBar
      v-if="store.error"
      variant="error"
    >订阅初始化失败：{{ store.error }}</HintBar>

    <div class="sub-toolbar">
      <h2
        id="settings-subscription"
        class="section-title sub-toolbar__title"
      >
        订阅列表
        <span class="list-count">{{ store.subscriptions.length }}</span>
      </h2>
      <div class="sub-toolbar__actions">
        <el-tooltip
          content="到期自动重新加载当前线路"
          placement="top"
          :show-after="400"
        >
          <span class="sub-option">
            <SolarIcon
              name="refresh"
              :size="14"
              aria-hidden="true"
            />
            <span class="sub-option__label">定时刷新</span>
            <el-select
              :model-value="store.refreshMinutes"
              :disabled="api.demoMode || savingRefresh"
              class="refresh-select"
              aria-label="定时刷新间隔"
              @change="onRefreshChange"
            >
              <el-option
                v-for="option in REFRESH_OPTIONS"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
          </span>
        </el-tooltip>
        <el-button
          text
          :disabled="api.demoMode || importing"
          @click="onImport"
        >
          <template #icon><SolarIcon name="cloud-upload" /></template>
          导入订阅
        </el-button>
        <el-button
          text
          :disabled="api.demoMode || exporting || !store.subscriptions.length"
          @click="onExport"
        >
          <template #icon><SolarIcon name="download" /></template>
          导出订阅
        </el-button>
        <el-button
          type="primary"
          @click="openAdd"
        >
          <template #icon><SolarIcon name="add" /></template>
          添加订阅
        </el-button>
      </div>
    </div>

    <div
      v-if="!store.subscriptions.length && !store.loading"
      class="empty-hint"
    >
      <p class="empty-title">还没有订阅</p>
      <p class="empty-desc">点击右上角「添加订阅」，填写名称与订阅链接。</p>
    </div>
    <p
      v-else-if="store.loading && !store.subscriptions.length"
      class="loading-hint"
    >
      订阅数据加载中…
    </p>
    <ul
      v-else
      class="sub-list"
      aria-label="订阅列表"
    >
      <li
        v-for="sub in store.subscriptions"
        :key="sub.url"
        class="sub-item"
        :class="{ 'is-active': isSubActive(sub), 'is-open': isRowOpen(sub) }"
      >
        <div class="sub-head">
          <div
            class="sub-main"
            @click="toggleRow(sub)"
          >
            <div class="sub-title-line">
              <span
                class="sub-name ellipsis-1"
                :title="sub.name"
              >{{ sub.name }}</span>
              <span
                v-if="isSubActive(sub)"
                class="sub-active"
              >当前启用</span>
            </div>
            <div class="sub-meta-line">
              <span
                class="sub-url ellipsis-1"
                :title="sub.url"
              >{{ sub.url }}</span>
            </div>
            <p
              v-if="isSubActive(sub) && activeLineNoLocal"
              class="line-warn line-warn--inline"
            >
              该线路暂无本机可用源，请切换线路
            </p>
          </div>
          <div class="sub-actions">
            <el-button
              v-if="isSubActive(sub)"
              text
              :loading="reloading"
              :disabled="reloading"
              @click="onReload"
            >
              <template #icon><SolarIcon name="refresh" /></template>
              重新加载
            </el-button>
            <el-dropdown
              trigger="click"
              @command="(cmd) => onSubCommand(cmd, sub)"
            >
              <el-button
                text
                circle
                aria-label="订阅操作"
              >
                <template #icon><SolarIcon name="menu-dots" /></template>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="edit">
                    <span class="menu-item">
                      <SolarIcon
                        name="file-pen"
                        :size="15"
                      />
                      编辑订阅
                    </span>
                  </el-dropdown-item>
                  <el-dropdown-item
                    command="remove"
                    divided
                  >
                    <span class="menu-item danger-item">
                      <SolarIcon
                        name="trash-bin-minimalistic"
                        :size="15"
                      />
                      删除订阅
                    </span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <button
              type="button"
              class="row-toggle"
              :aria-expanded="isRowOpen(sub)"
              :aria-label="isRowOpen(sub) ? `收起 ${sub.name}` : `展开 ${sub.name}`"
              @click="toggleRow(sub)"
            >
              <SolarIcon
                name="alt-arrow-down"
                :size="16"
                :class="{ 'is-open': isRowOpen(sub) }"
              />
            </button>
          </div>
        </div>

        <div
          v-if="isRowOpen(sub)"
          class="sub-detail"
        >
          <template v-if="isMulti(sub)">
            <p
              v-if="!addressesOf(sub).length"
              class="address-empty"
            >
              该订阅暂无可用地址（或正在加载）。
            </p>
            <el-scrollbar
              v-else
              class="address-scroll"
              max-height="240px"
            >
              <el-radio-group
                class="address-list"
                :model-value="store.enabled"
                :aria-label="`${sub.name} 的地址列表`"
                @change="onAddressChange"
              >
                <el-radio
                  v-for="addr in addressesOf(sub)"
                  :key="addr.url"
                  :value="addr.url"
                  class="address-item"
                >
                  <span class="address-line">
                    <span class="address-name ellipsis-1">{{ addr.name || addr.url }}</span>
                    <el-tag
                      v-if="addr.url === store.enabled"
                      size="small"
                      type="success"
                      effect="plain"
                    >
                      当前线路
                    </el-tag>
                  </span>
                  <span
                    v-if="addr.name && addr.name !== addr.url"
                    class="address-url ellipsis-1"
                  >
                    {{ addr.url }}
                  </span>
                  <span
                    class="address-stats"
                    :class="{
                      'address-stats--muted': !store.lineStatsOf(addr.url),
                      'address-stats--warn': lineNoLocal(addr.url),
                    }"
                  >
                    {{ statsTextOf(addr.url) }}
                  </span>
                </el-radio>
              </el-radio-group>
            </el-scrollbar>
          </template>

          <template v-if="isSubActive(sub) && store.enabled">
            <dl class="detail-grid">
              <template v-if="(store.activeLine || store.enabled) && (store.activeLine || store.enabled) !== sub.url">
                <dt>当前线路</dt>
                <dd class="detail-url detail-strong">{{ store.activeLine || store.enabled }}</dd>
              </template>
              <template v-if="store.enabledSubscriptionName">
                <dt>所属订阅</dt>
                <dd>{{ store.enabledSubscriptionName }}</dd>
              </template>
              <template v-if="store.activeLineName">
                <dt>线路</dt>
                <dd>{{ store.activeLineName }}</dd>
              </template>
              <template v-if="store.sourceUrl && store.sourceUrl !== sub.url">
                <dt>来源</dt>
                <dd class="detail-url">{{ store.sourceUrl }}</dd>
              </template>
              <template v-if="store.format">
                <dt>格式</dt>
                <dd>{{ store.format }} · {{ store.cacheHit ? '缓存命中' : '已联网拉取' }}</dd>
              </template>
              <template v-if="activeStats.total">
                <dt>可用源</dt>
                <dd>{{ describeSiteStats(activeStats) }}</dd>
              </template>
            </dl>

            <div
              v-if="prepareTotal > 0 || (prepareSnapshot?.jars.length ?? 0) > 0"
              class="jar-prepare"
              aria-labelledby="jar-prepare-title"
            >
              <div class="jar-prepare-head">
                <div class="jar-prepare-heading">
                  <h3
                    id="jar-prepare-title"
                    class="jar-prepare-title"
                  >
                    <SolarIcon
                      name="box"
                      :size="16"
                      aria-hidden="true"
                    />
                    jar 准备
                  </h3>
                  <p class="jar-prepare-desc">
                    同一个 jar 的站点共用一个宿主；内容相同的 jar 会复用转换缓存。
                  </p>
                </div>
                <el-button
                  text
                  :loading="preparing"
                  @click="onPrepare"
                >
                  <template #icon><SolarIcon name="refresh-circle" /></template>
                  立即准备
                </el-button>
              </div>

              <p class="jar-prepare-summary">
                <span>{{ prepareSites }} 个站点 · {{ prepareTotal }} 个 jar</span>
                <span
                  v-if="prepareSnapshot?.running"
                  class="jar-prepare-state"
                >
                  准备中 {{ prepareSnapshot.finished }}/{{ prepareSnapshot.total }} ·
                  {{ formatMs(prepareSnapshot.elapsedMs) }}
                </span>
                <span
                  v-else-if="prepareSnapshot?.total"
                  class="jar-prepare-state"
                >
                  上次准备转换 {{ prepareSnapshot.converted }} · 复用 {{ prepareSnapshot.reused }} ·
                  {{ formatMs(prepareSnapshot.elapsedMs) }}
                </span>
                <span
                  v-else
                  class="jar-prepare-state"
                >尚未准备</span>
              </p>

              <el-progress
                v-if="prepareSnapshot?.running"
                class="jar-prepare-bar"
                :percentage="preparePercent"
                :stroke-width="6"
                :show-text="false"
              />

              <ul
                v-if="prepareSnapshot?.jars.length"
                class="jar-list"
              >
                <li
                  v-for="it in prepareSnapshot.jars"
                  :key="it.jar"
                  class="jar-row"
                >
                  <span
                    class="jar-row-icon"
                    :class="rowState(it)"
                  >
                    <SolarIcon
                      :name="stageIconName(it)"
                      :size="15"
                      :spin="!!prepareSnapshot.running && !it.done && it.stage !== 'pending'"
                      aria-hidden="true"
                    />
                  </span>
                  <span class="jar-row-body">
                    <span
                      class="jar-row-name ellipsis-1"
                      :title="it.jar"
                    >{{ it.jar }}</span>
                    <span class="jar-row-meta">
                      覆盖 {{ it.sites }} 站 · {{ stageText(it) }}
                      <template v-if="it.elapsedMs"> · {{ formatMs(it.elapsedMs) }}</template>
                      <template v-if="it.error"> · {{ it.error }}</template>
                    </span>
                  </span>
                </li>
              </ul>
              <p
                v-else-if="prepareTotal"
                class="jar-prepare-empty"
              >
                线路加载完成后会显示准备进度。
              </p>
              <p
                v-if="prepareSnapshot?.error"
                class="jar-prepare-empty"
              >{{ prepareSnapshot.error }}</p>
            </div>
          </template>
          <p
            v-else-if="!isMulti(sub)"
            class="sub-detail-empty"
          >
            切换为当前线路后可查看加载详情与 jar 准备状态。
          </p>
        </div>
      </li>
    </ul>

    <!-- 添加 / 编辑订阅（同一个对话框） -->
    <el-dialog
      :model-value="dialogOpen"
      :title="dialogTitle"
      class="dlg-md sub-dialog"
      append-to-body
      align-center
      @update:model-value="(visible: boolean) => !visible && closeDialog()"
    >
      <div class="edit-field">
        <label
          class="switch-label"
          for="sub-name-input"
        >订阅名称</label>
        <el-input
          id="sub-name-input"
          v-model="editName"
          maxlength="40"
          placeholder="例如：小盒子 4K"
          aria-label="订阅名称"
          @keyup.enter="onSubmitDialog"
        />
      </div>
      <div class="edit-field">
        <label
          class="switch-label"
          for="sub-url-input"
        >订阅链接</label>
        <el-input
          id="sub-url-input"
          v-model="editUrl"
          placeholder="https://example.com/config.json"
          aria-label="订阅链接"
          @keyup.enter="onSubmitDialog"
        />
        <p class="field-hint">需要完整的 http(s) 地址。</p>
      </div>
      <template #footer>
        <div class="edit-footer">
          <el-button @click="closeDialog">
            <template #icon><SolarIcon name="close" /></template>
            取消
          </el-button>
          <el-button
            type="primary"
            :loading="savingEdit"
            :disabled="!canSubmitDialog"
            @click="onSubmitDialog"
          >
            <template #icon><SolarIcon name="check-circle" /></template>
            {{ dialogMode === 'add' ? '添加' : '保存' }}
          </el-button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>
<style scoped>
.sub-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.sub-toolbar__title {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0;
}

.sub-toolbar__actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.list-count {
  min-width: 22px;
  padding: 0 7px;
  border-radius: var(--radius-pill);
  background: var(--surface-inset);
  font-size: var(--fs-meta);
  font-weight: 500;
  line-height: 20px;
  text-align: center;
  color: var(--text-muted);
}

.sub-option {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-muted);
}

.sub-option__label {
  font-size: var(--fs-meta);
}

.refresh-select {
  width: 132px;
}

.empty-hint {
  margin-top: var(--space-4);
  padding: var(--space-5) var(--space-4);
  border: 1px dashed var(--edge);
  border-radius: var(--radius-md);
  text-align: center;
}

.empty-title {
  margin: 0;
  font-size: var(--fs-body);
  color: var(--text-regular);
}

.empty-desc {
  margin: var(--space-1) 0 0;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.loading-hint {
  margin: var(--space-3) 0 0;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.sub-list {
  margin: var(--space-3) 0 0;
  padding: 0;
  list-style: none;
}

.sub-item {
  position: relative;
  border-bottom: 1px solid var(--border-lighter);
  transition: background-color 0.16s ease;
}

.sub-item.is-open {
  background: transparent;
}

.sub-item.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: var(--space-3);
  bottom: var(--space-3);
  width: 3px;
  border-radius: 3px;
  background: var(--accent);
}

.sub-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-2) var(--space-3) var(--space-4);
  border-radius: var(--radius-sm);
}

.sub-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  cursor: pointer;
}

.sub-main:hover .sub-name {
  color: var(--accent);
}

.sub-title-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.sub-name {
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text);
}

.sub-active {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex-shrink: 0;
  color: var(--accent);
  font-size: var(--fs-meta);
  line-height: 1.4;
}

.sub-active::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.sub-meta-line {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}

.sub-url {
  min-width: 0;
  font-size: var(--fs-meta);
  line-height: 1.5;
  color: var(--text-muted);
}

.sub-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex-shrink: 0;
}

.sub-actions :deep(.el-button.is-text) {
  padding-left: var(--space-2);
  padding-right: var(--space-2);
}

.menu-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.danger-item {
  color: var(--danger);
}

.row-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 0.16s ease;
}

.row-toggle:hover {
  color: var(--text);
}

.row-toggle:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.row-toggle :deep(.solar-icon) {
  transition: transform 0.18s var(--ease);
}

.row-toggle :deep(.solar-icon.is-open) {
  transform: rotate(180deg);
}

.sub-detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4) var(--space-4);
  border-top: 1px solid var(--border-lighter);
}

.sub-detail-empty {
  margin: 0;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.detail-strong {
  color: var(--text);
  font-weight: 500;
}

.detail-url {
  word-break: break-all;
}

.line-warn {
  margin: 0 0 var(--space-2);
  padding: var(--space-1) var(--space-2);
  border-left: 3px solid var(--warning);
  border-radius: var(--radius-sm);
  background: var(--warning-weak);
  color: var(--warning);
  font-size: var(--fs-meta);
  line-height: 1.5;
}

.line-warn--inline {
  margin: var(--space-1) 0 0;
}

/* 多仓线路列表：单选圆圈隐藏，用行背景 + 左侧强调条表达选中 */
.address-empty {
  margin: 0;
  padding: var(--space-1) 0;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.address-scroll {
  padding-right: var(--space-1);
}

.address-list {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
}

.address-item {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: auto;
  margin: 0;
  padding: var(--space-3) var(--space-2);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.address-item + .address-item {
  border-top: 1px solid var(--border-lighter);
}

.address-item:hover {
  background: transparent;
}

.address-item:hover .address-name {
  color: var(--accent);
}

.address-item :deep(.el-radio__input) {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.address-item:has(:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.address-item.is-checked {
  background: transparent;
  box-shadow: inset 2px 0 0 var(--accent);
}

.address-item.is-checked:hover {
  background: transparent;
}

.address-item.is-checked .address-name {
  color: var(--accent);
  font-weight: 600;
}

.address-item :deep(.el-radio__label) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  padding-left: 0;
}

.address-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.address-name {
  min-width: 0;
  font-size: var(--fs-body);
  font-weight: 500;
  color: var(--text);
}

.address-url {
  margin-top: 2px;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.address-stats {
  margin-top: var(--space-1);
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.address-stats--muted {
  color: var(--text-muted);
  opacity: 0.85;
}

.address-stats--warn {
  color: var(--warning);
}

/* 当前线路的 jar 准备（只在展开的详情里出现） */
.jar-prepare {
  margin: 0;
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-lighter);
}

.jar-prepare-head {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
  justify-content: space-between;
}

.jar-prepare-heading {
  flex: 1;
  min-width: 0;
}

.jar-prepare-head > .el-button {
  flex: 0 0 auto;
}

.jar-prepare-title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0 0 var(--space-1);
  font-size: var(--fs-body);
  font-weight: 600;
  color: var(--text);
}

.jar-prepare-desc {
  max-width: 60ch;
  margin: 0;
  font-size: var(--fs-meta);
  line-height: 1.65;
  color: var(--text-muted);
}

.jar-prepare-summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  align-items: center;
  margin: var(--space-3) 0 var(--space-2);
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.jar-prepare-summary strong {
  font-weight: 600;
  color: var(--text);
}

.jar-prepare-state {
  margin-left: auto;
}

.jar-prepare-bar {
  margin: var(--space-1) 0 var(--space-2);
}

.jar-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.jar-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-1) 0;
}

.jar-row-icon {
  display: inline-flex;
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--text-muted);
}

.jar-row-icon.is-running {
  color: var(--accent);
}

.jar-row-icon.is-ok {
  color: var(--success);
}

.jar-row-icon.is-error {
  color: var(--danger);
}

.jar-row-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.jar-row-name {
  font-size: var(--fs-meta);
  color: var(--text);
}

.jar-row-meta {
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.jar-prepare-empty {
  margin: var(--space-2) 0 0;
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.edit-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.edit-field .switch-label {
  font-size: var(--fs-meta);
  color: var(--text-muted);
}

.edit-field .field-hint {
  margin: 0;
}

.edit-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* 弹窗被 teleport 到 body，设置页的输入框样式够不到，这里单独补一层 */
:global(.sub-dialog .el-input__wrapper) {
  background-color: var(--surface);
  box-shadow: 0 0 0 1px var(--edge-strong) inset !important;
  transition: box-shadow 0.16s var(--ease);
}

:global(.sub-dialog .el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--accent) inset !important;
}

:global(.sub-dialog .el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--accent) inset, var(--ring) !important;
}

@media (max-width: 860px) {
  .jar-prepare-head {
    flex-wrap: wrap;
  }
}
</style>
