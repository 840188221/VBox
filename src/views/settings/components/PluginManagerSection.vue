<!-- 设置页 · 插件：应用型插件管理（安装 / 启用 / 卸载 / 开发者模式）
      开发文档通过标题旁的说明按钮以弹窗打开。插件包格式 .vboxpkg（ZIP + plugin.json），
      后端目录 <app_data_dir>/extensions/<id>/，数据目录 extensions-data/。 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import * as api from '@/api'
import HintBar from '@/components/HintBar.vue'
import SolarIcon from '@/components/SolarIcon.vue'
import { proxyImage } from '@/utils/image'
import PluginDocsSection from './PluginDocsSection.vue'
import { useUiStore } from '@/store/ui'
import { usePluginsStore } from '@/store/plugins'
import type {
  AppPluginInfo,
  AppPluginOverview,
  AppPluginPreview,
  AppPluginRepoEntry,
  AppPluginRepoOverview,
  AppPluginRepoPlugin,
  ExtDevSessionInfo,
} from '@/types'

const PERMISSION_LABELS: Record<string, string> = {
  net: '网络访问',
  media: '媒体流',
  player: '播放控制',
  download: '下载',
  filters: '滤镜',
  storage: '本地存储',
  auth: '账号登录',
  files: '本地文件',
  library: '收藏与历史',
}

const ui = useUiStore()
const router = useRouter()
const plugins = usePluginsStore()
const docsOpen = ref(false)
const overview = ref<AppPluginOverview>({
  root: '',
  dataRoot: '',
  sdkVersion: '',
  disabled: false,
  lastError: '',
  plugins: [],
})
const loading = ref(true)
const busy = ref('')
const expanded = ref<string[]>([])

const devSessions = ref<ExtDevSessionInfo[]>([])
const devBusy = ref('')
const devError = ref('')
const devDialogOpen = ref(false)
const devDialogMode = ref<'add' | 'edit'>('add')
const devDialogKey = ref('')
const devDialogPath = ref('')
const devDialogServer = ref('')
const devDialogBusy = ref(false)
const devDialogTitle = computed(() =>
  devDialogMode.value === 'add' ? '添加开发插件' : '开发服务器地址',
)
const devDialogPathList = computed(() => {
  if (devDialogMode.value === 'edit') return devDialogPath.value.trim() ? [devDialogPath.value.trim()] : []
  return splitDevPathLines(devDialogPath.value)
})
const canSubmitDevDialog = computed(
  () =>
    !devDialogBusy.value &&
    (devDialogMode.value === 'edit' || devDialogPathList.value.length > 0),
)

const remoteOpen = ref(false)
const remoteUrl = ref('')
const remoteSha = ref('')
const remoteBusy = ref(false)

const preview = ref<AppPluginPreview | null>(null)
const previewOpen = ref(false)

const repoOverview = ref<AppPluginRepoOverview | null>(null)
const repoLoading = ref(false)
const repoError = ref('')
const repoBusy = ref('')
const repoDialogOpen = ref(false)
const repoUrlInput = ref('')
const repoAddBusy = ref(false)
/** 本机图片代理前缀（见 utils/image.ts proxyImage）；仓库图标来自 GitHub 等外站时走代理。 */
const imageProxyBase = ref<string | null>(null)

function iconSrc(icon: string | null | undefined): string {
  return proxyImage(icon, imageProxyBase.value)
}

const canAddRepo = computed(
  () => /^https:\/\//i.test(repoUrlInput.value.trim()) && !repoAddBusy.value,
)

const installedById = computed<Map<string, AppPluginInfo>>(
  () => new Map(overview.value.plugins.map((plugin) => [plugin.id, plugin])),
)

/** 合并视图：插件仓库条目带上已安装实例，已装状态 / 启停 / 卸载都直接落在同一行。 */
interface PluginRepoRow {
  entry: AppPluginRepoPlugin
  installed: AppPluginInfo | null
  /** 仓库索引图标优先；未提供时回退已安装清单里的图标（data URL） */
  icon: string | null
}

interface PluginRepoGroup {
  repo: AppPluginRepoEntry
  rows: PluginRepoRow[]
}

const allRepoGroups = computed<PluginRepoGroup[]>(() =>
  (repoOverview.value?.repos ?? []).map((repo) => ({
    repo,
    rows: repo.plugins.map((entry) => {
      const installed = installedById.value.get(entry.id) ?? null
      const rawIcon = entry.icon || installed?.icon || null
      return {
        entry,
        installed,
        icon: rawIcon ? iconSrc(rawIcon) : null,
      }
    }),
  })),
)

/** 仓库中标记 hidden 的条目（如 VBox 能力演示）：不在插件市场列表显示，只在开发者模式提供安装入口。 */
const hiddenRepoRows = computed<PluginRepoRow[]>(() => {
  const rows: PluginRepoRow[] = []
  const seen = new Set<string>()
  for (const group of allRepoGroups.value) {
    for (const row of group.rows) {
      if (!row.entry.hidden || seen.has(row.entry.id)) continue
      seen.add(row.entry.id)
      rows.push(row)
    }
  }
  return rows.sort((a, b) => Number(b.entry.official) - Number(a.entry.official))
})

/** 插件市场列表：过滤 hidden 条目，但已安装的 hidden 插件也视为仓库内条目，不再落入 extraInstalled。 */
const repoGroups = computed<PluginRepoGroup[]>(() =>
  allRepoGroups.value.map((group) => ({
    ...group,
    rows: group.rows.filter((row) => !row.entry.hidden),
  })),
)

/** 已安装但不在任何仓库里的插件（本地安装包 / 仓库已移除），追加在同一列表末尾管理。 */
const extraInstalled = computed<AppPluginInfo[]>(() => {
  const listed = new Set<string>()
  for (const group of allRepoGroups.value) {
    for (const row of group.rows) listed.add(row.entry.id)
  }
  return overview.value.plugins.filter((plugin) => !listed.has(plugin.id))
})

const initialLoading = computed(
  () => (loading.value || repoLoading.value) && !repoOverview.value,
)

const refreshing = computed(() => loading.value || repoLoading.value)

const canRemoteSubmit = computed(
  () => /^https:\/\//i.test(remoteUrl.value.trim()) && !remoteBusy.value,
)

const previewPrimaryText = computed(() => {
  const current = preview.value
  if (!current) return '确认安装'
  if (!current.isUpdate) return '确认安装'
  return current.isDowngrade ? '降级安装' : '确认更新'
})

function permissionLabel(permission: string): string {
  return PERMISSION_LABELS[permission] ?? permission
}

function sourceText(source: string): string {
  if (!source || source === 'local') return '本地插件包'
  return source
}

function metaText(plugin: Pick<AppPluginPreview, 'source' | 'author' | 'license'>): string {
  const parts = [plugin.source === 'local' ? '本地安装' : '网络安装']
  if (plugin.author) parts.push(`作者 ${plugin.author}`)
  if (plugin.license) parts.push(plugin.license)
  return parts.join(' · ')
}

function navText(plugin: Pick<AppPluginPreview, 'nav'>): string {
  if (!plugin.nav.length) return '未声明'
  return plugin.nav.map((item) => `${item.title}（${item.page}）`).join('、')
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function storeStatusText(entry: AppPluginRepoPlugin): string {
  if (entry.updateAvailable && entry.latest) return `可更新至 v${entry.latest.version}`
  if (entry.installedVersion) return `已安装 v${entry.installedVersion}`
  if (!entry.latest) return '无兼容版本'
  return '未安装'
}

function storeStatusClass(entry: AppPluginRepoPlugin): string {
  if (entry.updateAvailable) return 'is-update'
  if (entry.installedVersion) return 'is-on'
  if (!entry.latest) return 'is-error'
  return ''
}

function storeMetaText(entry: AppPluginRepoPlugin): string {
  const latest = entry.latest
  if (!latest) return '当前 VBox SDK 没有兼容版本'
  const parts = [`v${latest.version}`, `SDK ${latest.sdk}`]
  if (latest.size != null) parts.push(formatSize(latest.size))
  return parts.join(' · ')
}

function isNewPermission(permission: string): boolean {
  return !!preview.value?.isUpdate && preview.value.addedPermissions.includes(permission)
}

function isNewNet(host: string): boolean {
  return !!preview.value?.isUpdate && preview.value.addedNet.includes(host)
}

async function load() {
  loading.value = true
  try {
    overview.value = await api.appPluginOverview()
  } catch (error) {
    ui.notify('读取插件列表失败：' + api.formatError(error), 'error')
  } finally {
    loading.value = false
  }
  await loadDev()
  void plugins.refresh()
}

async function loadDev() {
  devError.value = ''
  try {
    devSessions.value = await api.appPluginDevOverview()
  } catch (error) {
    devSessions.value = []
    devError.value = api.formatError(error)
  }
}

async function loadRepos(manual = false) {
  if (repoLoading.value) return
  repoLoading.value = true
  repoError.value = ''
  try {
    const overview = await api.appPluginRepoRefresh()
    repoOverview.value = overview
    plugins.setRepoOverview(overview)
    if (manual) ui.notify('插件列表已刷新', 'success')
  } catch (error) {
    repoError.value = api.formatError(error)
    if (manual) ui.notify('刷新插件列表失败：' + repoError.value, 'error')
  } finally {
    repoLoading.value = false
  }
}

async function refreshAll() {
  if (refreshing.value || busy.value || repoBusy.value) return
  await Promise.all([load(), loadRepos(true)])
}

function repoInstallKey(entry: AppPluginRepoPlugin): string {
  return `install:${entry.source}:${entry.id}`
}

function repoEntryBusy(entry: AppPluginRepoPlugin): boolean {
  return repoBusy.value === repoInstallKey(entry)
}

function repoEntryDisabled(entry: AppPluginRepoPlugin): boolean {
  return !!busy.value || (!!repoBusy.value && !repoEntryBusy(entry)) || repoLoading.value
}

async function installFromRepo(entry: AppPluginRepoPlugin) {
  const latest = entry.latest
  if (!latest || busy.value || repoBusy.value) return
  repoBusy.value = repoInstallKey(entry)
  try {
    const result = await api.appPluginDownload(latest.download, latest.sha256)
    preview.value = result
    previewOpen.value = true
  } catch (error) {
    ui.notify('从插件仓库下载失败：' + api.formatError(error), 'error')
  } finally {
    repoBusy.value = ''
  }
}

function openRepoDialog() {
  if (busy.value || repoBusy.value || repoLoading.value) return
  repoUrlInput.value = ''
  repoDialogOpen.value = true
}

async function submitRepoAdd() {
  if (!canAddRepo.value) return
  repoAddBusy.value = true
  try {
    await api.appPluginRepoAdd(repoUrlInput.value.trim())
    repoDialogOpen.value = false
    ui.notify('已添加插件仓库', 'success')
    await loadRepos()
  } catch (error) {
    ui.notify('添加插件仓库失败：' + api.formatError(error), 'error')
  } finally {
    repoAddBusy.value = false
  }
}

async function removeRepo(repo: AppPluginRepoEntry) {
  if (busy.value || repoBusy.value || repoLoading.value) return
  try {
    await ElMessageBox.confirm(
      `移除插件仓库「${repo.url}」只影响列表显示，不会卸载已安装的插件。`,
      '移除插件仓库',
      {
        type: 'warning',
        confirmButtonText: '移除',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  repoBusy.value = `remove:${repo.url}`
  try {
    await api.appPluginRepoRemove(repo.url)
    ui.notify('已移除插件仓库', 'success')
    await loadRepos()
  } catch (error) {
    ui.notify('移除插件仓库失败：' + api.formatError(error), 'error')
  } finally {
    repoBusy.value = ''
  }
}

function openAddDevDialog() {
  if (devBusy.value || busy.value) return
  devDialogMode.value = 'add'
  devDialogKey.value = ''
  devDialogPath.value = ''
  devDialogServer.value = ''
  devDialogOpen.value = true
}

function openEditDevDialog(dev: ExtDevSessionInfo) {
  if (devBusy.value || busy.value) return
  devDialogMode.value = 'edit'
  devDialogKey.value = dev.key
  devDialogPath.value = dev.root
  devDialogServer.value = dev.devServer ?? ''
  devDialogOpen.value = true
}

function splitDevPathLines(raw: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of raw.split(/\r?\n/)) {
    const value = line.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

async function pickDevDialogDirs() {
  if (devDialogBusy.value || devDialogMode.value !== 'add') return
  try {
    const picked = await api.appPluginDevPickDirs()
    if (!picked.length) return
    const merged = splitDevPathLines([...splitDevPathLines(devDialogPath.value), ...picked].join('\n'))
    devDialogPath.value = merged.join('\n')
  } catch (error) {
    ui.notify('选择开发目录失败：' + api.formatError(error), 'error')
  }
}

async function submitDevDialog() {
  if (devDialogBusy.value) return
  const server = devDialogServer.value.trim()
  if (devDialogMode.value === 'add') {
    const paths = devDialogPathList.value
    if (!paths.length) {
      ui.notify('请选择包含 plugin.json 的开发目录', 'warning')
      return
    }
    if (paths.length > 1 && server) {
      ui.notify('一次添加多个目录时请留空 Dev Server 地址，可在添加后逐个设置', 'warning')
      return
    }
    devDialogBusy.value = true
    const added: ExtDevSessionInfo[] = []
    const failed: Array<{ path: string; message: string }> = []
    try {
      for (const path of paths) {
        try {
          const info = await api.appPluginDevOpen(path, paths.length === 1 ? server || null : null)
          added.push(info)
        } catch (error) {
          failed.push({ path, message: api.formatError(error) })
        }
      }
      if (added.length && !failed.length) {
        ui.notify(
          added.length === 1
            ? `已添加开发插件「${added[0].name}」`
            : `已添加 ${added.length} 个开发插件`,
          'success',
        )
        devDialogOpen.value = false
      } else if (added.length && failed.length) {
        ui.notify(
          `已添加 ${added.length} 个开发插件，${failed.length} 个失败：${failed[0].message}`,
          'warning',
        )
        devDialogPath.value = failed.map((item) => item.path).join('\n')
      } else {
        ui.notify(`添加开发插件失败：${failed[0]?.message ?? '未知错误'}`, 'error')
      }
    } finally {
      devDialogBusy.value = false
      await loadDev()
      void plugins.refresh()
    }
    return
  }
  devDialogBusy.value = true
  try {
    const info = await api.appPluginDevSetServer(devDialogKey.value, server || null)
    ui.notify(`已更新「${info.name}」的开发服务器`, 'success')
    devDialogOpen.value = false
    await loadDev()
    void plugins.refresh()
  } catch (error) {
    ui.notify('更新开发服务器失败：' + api.formatError(error), 'error')
  } finally {
    devDialogBusy.value = false
  }
}

async function refreshDev(dev: ExtDevSessionInfo) {
  if (devBusy.value || busy.value) return
  devBusy.value = `refresh:${dev.key}`
  try {
    const info = await api.appPluginDevRefresh(dev.key)
    ui.notify(`已重新读取「${info.name || '开发插件'}」的插件清单`, 'success')
  } catch (error) {
    ui.notify('刷新插件清单失败：' + api.formatError(error), 'error')
  } finally {
    devBusy.value = ''
    await loadDev()
    void plugins.refresh()
  }
}

async function toggleDevEnabled(dev: ExtDevSessionInfo, enabled: boolean) {
  if (devBusy.value || busy.value) return
  devBusy.value = `toggle:${dev.key}`
  try {
    await api.appPluginDevSetEnabled(dev.key, enabled)
    await loadDev()
    void plugins.refresh()
  } catch (error) {
    ui.notify('切换开发插件状态失败：' + api.formatError(error), 'error')
  } finally {
    devBusy.value = ''
  }
}

async function closeDev(dev: ExtDevSessionInfo) {
  if (devBusy.value || busy.value) return
  devBusy.value = `close:${dev.key}`
  try {
    await api.appPluginDevClose(dev.key)
    await loadDev()
    void plugins.refresh()
  } catch (error) {
    ui.notify('移除开发插件失败：' + api.formatError(error), 'error')
  } finally {
    devBusy.value = ''
  }
}

function openDev(dev: ExtDevSessionInfo) {
  if (!dev.enabled || !dev.available) return
  const page = dev.contributes.nav[0]?.page
  void router.push({
    name: 'plugin',
    params: { key: dev.key, ...(page ? { page } : {}) },
  })
}

function openInstalledPlugin(plugin: AppPluginInfo) {
  if (!plugin.enabled) return
  const page = plugin.nav[0]?.page
  void router.push({
    name: 'plugin',
    params: { key: plugin.id, ...(page ? { page } : {}) },
  })
}

function toggleExpanded(id: string) {
  expanded.value = expanded.value.includes(id)
    ? expanded.value.filter((item) => item !== id)
    : [...expanded.value, id]
}

async function openLocalInstall() {
  if (busy.value) return
  busy.value = 'pick'
  try {
    const result = await api.appPluginPickPackage()
    if (result) {
      preview.value = result
      previewOpen.value = true
    }
  } catch (error) {
    ui.notify('导入插件包失败：' + api.formatError(error), 'error')
  } finally {
    busy.value = ''
  }
}

function openRemoteInstall() {
  if (busy.value) return
  remoteUrl.value = ''
  remoteSha.value = ''
  remoteOpen.value = true
}

async function submitRemoteInstall() {
  if (!canRemoteSubmit.value) return
  const url = remoteUrl.value.trim()
  const sha = remoteSha.value.trim()
  if (sha && !/^[0-9a-f]{64}$/i.test(sha)) {
    ui.notify('SHA-256 应为 64 位十六进制字符串', 'warning')
    return
  }
  remoteBusy.value = true
  try {
    const result = await api.appPluginDownload(url, sha || undefined)
    remoteOpen.value = false
    preview.value = result
    previewOpen.value = true
  } catch (error) {
    ui.notify('下载插件包失败：' + api.formatError(error), 'error')
  } finally {
    remoteBusy.value = false
  }
}

async function confirmInstall() {
  const current = preview.value
  if (!current || busy.value) return
  busy.value = 'commit'
  try {
    overview.value = await api.appPluginCommit(current.token)
    previewOpen.value = false
    preview.value = null
    ui.notify(`已安装「${current.name}」`, 'success')
    void plugins.refresh()
    void loadRepos()
  } catch (error) {
    ui.notify('安装失败：' + api.formatError(error), 'error')
  } finally {
    busy.value = ''
  }
}

async function cancelPreview() {
  if (busy.value === 'commit') return
  const current = preview.value
  preview.value = null
  previewOpen.value = false
  if (!current) return
  try {
    await api.appPluginCancel(current.token)
  } catch {
    /* 临时目录由宿主清理，这里失败不影响界面 */
  }
}

/** 通过右上角 / Esc / 遮罩关闭确认框时也要清理临时目录。 */
function onPreviewClosed() {
  const current = preview.value
  preview.value = null
  if (!current) return
  void api.appPluginCancel(current.token).catch(() => {
    /* 忽略清理失败 */
  })
}

async function onToggle(plugin: AppPluginInfo, enabled: boolean) {
  if (busy.value) return
  busy.value = `toggle:${plugin.id}`
  try {
    overview.value = await api.appPluginSetEnabled(plugin.id, enabled)
    ui.notify(enabled ? `已启用「${plugin.name}」` : `已停用「${plugin.name}」`, 'success')
    void plugins.refresh()
  } catch (error) {
    ui.notify('操作失败：' + api.formatError(error), 'error')
  } finally {
    busy.value = ''
  }
}

async function uninstall(plugin: AppPluginInfo) {
  if (busy.value) return
  try {
    await ElMessageBox.confirm(
      `卸载「${plugin.name}」将删除插件程序和它的本地数据（含 Cookie / 存储），且无法恢复。`,
      '卸载插件',
      {
        type: 'warning',
        confirmButtonText: '卸载',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    )
  } catch {
    return
  }
  busy.value = `remove:${plugin.id}`
  try {
    overview.value = await api.appPluginUninstall(plugin.id)
    expanded.value = expanded.value.filter((item) => item !== plugin.id)
    ui.notify(`已卸载「${plugin.name}」`, 'success')
    void plugins.refresh()
    void loadRepos()
  } catch (error) {
    ui.notify('卸载失败：' + api.formatError(error), 'error')
  } finally {
    busy.value = ''
  }
}

async function openDir() {
  if (busy.value) return
  busy.value = 'dir'
  try {
    await api.appPluginOpenDir()
  } catch (error) {
    ui.notify('打开插件目录失败：' + api.formatError(error), 'error')
  } finally {
    busy.value = ''
  }
}

async function openUrl(url?: string | null) {
  if (!url) return
  try {
    await api.pluginOpenUrl(url)
  } catch (error) {
    ui.notify('打开主页失败：' + api.formatError(error), 'error')
  }
}

function uninstallEntry(row: PluginRepoRow) {
  if (row.installed) void uninstall(row.installed)
}

function onToggleEntry(row: PluginRepoRow, value: unknown) {
  if (row.installed) void onToggle(row.installed, Boolean(value))
}

let devChangedUnlisten: (() => void) | null = null

onMounted(() => {
  void load()
  void loadRepos()
  void api
    .localBase()
    .then((base) => {
      imageProxyBase.value = base ? `${base}/img?url=` : null
    })
    .catch(() => {
      imageProxyBase.value = null
    })
  void (async () => {
    try {
      const { listen } = await import('@tauri-apps/api/event')
      devChangedUnlisten = await listen('ext:dev-changed', () => {
        void loadDev()
        void plugins.refresh()
      })
    } catch {
      // 浏览器预览没有 Tauri 事件系统
    }
  })()
})

onBeforeUnmount(() => {
  devChangedUnlisten?.()
  devChangedUnlisten = null
})
</script>

<template>
  <div class="settings-cards">
    <section class="settings-card vbox-panel plugin-manager" aria-labelledby="settings-app-plugins">
    <header class="section-head">
      <div class="section-head-text">
        <div class="section-heading">
          <h2 id="settings-app-plugins" class="section-title">插件</h2>
          <button
            type="button"
            class="plugin-help"
            title="查看插件开发文档"
            aria-label="查看插件开发文档"
            @click="docsOpen = true"
          >
            <SolarIcon name="info-circle" :size="16" />
          </button>
          <span class="plugin-count">已安装 {{ overview.plugins.length }}</span>
        </div>
      </div>
      <div class="plugin-head-actions">
        <el-button
          circle
          :loading="busy === 'dir'"
          :disabled="!overview.root || !!busy"
          aria-label="打开插件目录"
          title="打开插件目录"
          @click="openDir"
        >
          <template #icon><SolarIcon name="folder-open" /></template>
        </el-button>
        <el-button
          circle
          :loading="refreshing"
          :disabled="!!busy || !!repoBusy"
          aria-label="刷新插件列表"
          title="刷新插件列表"
          @click="refreshAll"
        >
          <template #icon><SolarIcon name="refresh" /></template>
        </el-button>
        <el-button :loading="busy === 'pick'" :disabled="!!busy" @click="openLocalInstall">
          <template #icon><SolarIcon name="folder-open" /></template>
          本地安装
        </el-button>
        <el-button :disabled="!!busy" @click="openRemoteInstall">
          <template #icon><SolarIcon name="download" /></template>
          网络安装
        </el-button>
        <el-button :disabled="!!busy || !!repoBusy || repoLoading" @click="openRepoDialog">
          <template #icon><SolarIcon name="add" /></template>
          添加仓库
        </el-button>
      </div>
    </header>

    <div class="plugin-manage">
      <HintBar v-if="overview.disabled" variant="warning">
        应用插件已被安全模式禁用：当前以 <code>VBOX_DISABLE_APP_PLUGINS=1</code> 启动，
        已安装插件不会加载；去掉该环境变量后重启即可恢复。
      </HintBar>
      <HintBar v-if="overview.lastError" variant="error">{{ overview.lastError }}</HintBar>
      <HintBar v-if="repoError" variant="error">{{ repoError }}</HintBar>

      <div v-if="initialLoading" class="plugin-loading">正在读取插件列表…</div>

      <template v-else>
        <div v-for="group in repoGroups" :key="group.repo.url" class="plugin-repo">
          <div class="plugin-repo-head">
            <div class="plugin-repo-source">
              <span class="plugin-repo-name">
                {{ group.repo.official ? 'VBox 插件库' : '自定义仓库' }}
              </span>
              <span class="plugin-repo-url" :title="group.repo.url">{{ group.repo.url }}</span>
            </div>
            <el-button
              v-if="!group.repo.official"
              link
              type="danger"
              :disabled="!!busy || !!repoBusy || repoLoading"
              @click="removeRepo(group.repo)"
            >
              移除
            </el-button>
          </div>
          <HintBar v-if="group.repo.error" variant="error">{{ group.repo.error }}</HintBar>
          <ul v-else-if="group.rows.length" class="plugin-store-list">
            <li
              v-for="row in group.rows"
              :key="`${group.repo.url}#${row.entry.id}`"
              class="plugin-store-row"
            >
              <div class="plugin-icon plugin-store-icon">
                <img v-if="row.icon" :src="row.icon" :alt="row.entry.name" />
                <SolarIcon v-else name="box" :size="22" />
              </div>
              <div class="plugin-store-main">
                <div class="plugin-store-head">
                  <span class="plugin-store-name">{{ row.entry.name }}</span>
                  <span class="plugin-status" :class="storeStatusClass(row.entry)">
                    <span class="plugin-status-dot" />
                    {{ storeStatusText(row.entry) }}
                  </span>
                  <button
                    v-if="row.entry.homepage"
                    type="button"
                    class="plugin-home"
                    :title="row.entry.homepage"
                    @click="openUrl(row.entry.homepage)"
                  >
                    <SolarIcon name="square-arrow-right-up" :size="12" />
                    项目地址
                  </button>
                </div>
                <p class="plugin-store-meta">{{ storeMetaText(row.entry) }}</p>
                <p v-if="row.entry.summary" class="plugin-store-desc">{{ row.entry.summary }}</p>
                <div v-if="row.entry.latest?.permissions.length" class="plugin-tags">
                  <span
                    v-for="permission in row.entry.latest.permissions"
                    :key="permission"
                    class="plugin-tag"
                  >
                    {{ permissionLabel(permission) }}
                  </span>
                </div>
                <div
                  v-if="row.installed && expanded.includes(row.installed.id)"
                  class="plugin-details"
                >
                  <dl class="detail-grid">
                    <dt>插件 ID</dt>
                    <dd>{{ row.installed.id }}</dd>
                    <dt>入口页面</dt>
                    <dd>{{ row.installed.entry }}</dd>
                    <dt>SDK 范围</dt>
                    <dd>{{ row.installed.sdk }}</dd>
                    <dt>安装来源</dt>
                    <dd>{{ sourceText(row.installed.source) }}</dd>
                    <dt>作者</dt>
                    <dd>{{ row.installed.author || '未提供' }}</dd>
                    <dt>可访问主机</dt>
                    <dd>{{ row.installed.net.length ? row.installed.net.join('、') : '无' }}</dd>
                    <dt>导航入口</dt>
                    <dd>{{ navText(row.installed) }}</dd>
                  </dl>
                </div>
              </div>
              <div class="plugin-store-side">
                <el-button
                  v-if="row.entry.latest && !row.installed"
                  type="primary"
                  size="small"
                  :loading="repoEntryBusy(row.entry)"
                  :disabled="repoEntryDisabled(row.entry)"
                  @click="installFromRepo(row.entry)"
                >
                  安装
                </el-button>
                <el-button
                  v-else-if="row.entry.latest && row.entry.updateAvailable && row.installed"
                  type="primary"
                  size="small"
                  :loading="repoEntryBusy(row.entry)"
                  :disabled="repoEntryDisabled(row.entry)"
                  @click="installFromRepo(row.entry)"
                >
                  更新
                </el-button>
                <template v-if="row.installed">
                  <div class="plugin-switch">
                    <span class="plugin-switch-label">
                      {{ row.installed.enabled ? '启用中' : '已停用' }}
                    </span>
                    <el-switch
                      :model-value="row.installed.enabled"
                      :disabled="overview.disabled || !!busy"
                      :aria-label="`启用或停用 ${row.entry.name}`"
                      @change="(value) => onToggleEntry(row, Boolean(value))"
                    />
                  </div>
                  <div class="plugin-row-actions plugin-row-actions--end">
                    <el-button link type="primary" size="small" @click="toggleExpanded(row.entry.id)">
                      {{ expanded.includes(row.entry.id) ? '收起' : '详情' }}
                    </el-button>
                    <el-button
                      link
                      type="danger"
                      size="small"
                      :loading="busy === `remove:${row.entry.id}`"
                      :disabled="!!busy"
                      @click="uninstallEntry(row)"
                    >
                      卸载
                    </el-button>
                  </div>
                </template>
              </div>
            </li>
          </ul>
          <p v-else class="plugin-store-empty">该仓库暂无可用插件。</p>
        </div>

        <ul v-if="extraInstalled.length" class="plugin-store-list plugin-extra-installed">
          <li v-for="plugin in extraInstalled" :key="plugin.id" class="plugin-store-row">
            <div class="plugin-icon plugin-store-icon">
              <img v-if="plugin.icon" :src="iconSrc(plugin.icon)" :alt="plugin.name" />
              <SolarIcon v-else name="box" :size="22" />
            </div>
            <div class="plugin-store-main">
              <div class="plugin-store-head">
                <span class="plugin-store-name">{{ plugin.name }}</span>
                <span class="plugin-version">v{{ plugin.version }}</span>
                <span class="plugin-status" :class="{ 'is-on': plugin.enabled }">
                  <span class="plugin-status-dot" />
                  {{ plugin.enabled ? '已启用' : '已停用' }}
                </span>
                <button
                  v-if="plugin.homepage"
                  type="button"
                  class="plugin-home"
                  :title="plugin.homepage"
                  @click="openUrl(plugin.homepage)"
                >
                  <SolarIcon name="square-arrow-right-up" :size="12" />
                  项目地址
                </button>
              </div>
              <p class="plugin-store-meta">{{ metaText(plugin) }}</p>
              <p v-if="plugin.description" class="plugin-store-desc">{{ plugin.description }}</p>
              <div class="plugin-tags">
                <span v-for="permission in plugin.permissions" :key="permission" class="plugin-tag">
                  {{ permissionLabel(permission) }}
                </span>
                <span v-if="!plugin.permissions.length" class="plugin-tag is-muted">无特殊权限</span>
              </div>
              <div v-if="expanded.includes(plugin.id)" class="plugin-details">
                <dl class="detail-grid">
                  <dt>插件 ID</dt>
                  <dd>{{ plugin.id }}</dd>
                  <dt>入口页面</dt>
                  <dd>{{ plugin.entry }}</dd>
                  <dt>SDK 范围</dt>
                  <dd>{{ plugin.sdk }}</dd>
                  <dt>安装来源</dt>
                  <dd>{{ sourceText(plugin.source) }}</dd>
                  <dt>作者</dt>
                  <dd>{{ plugin.author || '未提供' }}</dd>
                  <dt>可访问主机</dt>
                  <dd>{{ plugin.net.length ? plugin.net.join('、') : '无' }}</dd>
                  <dt>导航入口</dt>
                  <dd>{{ navText(plugin) }}</dd>
                </dl>
              </div>
            </div>
            <div class="plugin-store-side">
              <div class="plugin-switch">
                <span class="plugin-switch-label">{{ plugin.enabled ? '启用中' : '已停用' }}</span>
                <el-switch
                  :model-value="plugin.enabled"
                  :disabled="overview.disabled || !!busy"
                  :aria-label="`启用或停用 ${plugin.name}`"
                  @change="(value) => onToggle(plugin, Boolean(value))"
                />
              </div>
              <div class="plugin-row-actions plugin-row-actions--end">
                <el-button link type="primary" size="small" @click="toggleExpanded(plugin.id)">
                  {{ expanded.includes(plugin.id) ? '收起' : '详情' }}
                </el-button>
                <el-button
                  link
                  type="danger"
                  size="small"
                  :loading="busy === `remove:${plugin.id}`"
                  :disabled="!!busy"
                  @click="uninstall(plugin)"
                >
                  卸载
                </el-button>
              </div>
            </div>
          </li>
        </ul>

        <p
          v-if="!repoGroups.length && !extraInstalled.length && !repoError"
          class="plugin-store-empty"
        >
          暂无可用插件。
        </p>
      </template>
    </div>
    </section>

    <section class="settings-card vbox-panel" aria-labelledby="settings-plugin-dev">
      <header class="section-head">
        <div class="section-head-text">
          <div class="section-heading">
            <h2 id="settings-plugin-dev" class="section-title">开发者模式</h2>
            <span class="plugin-dev-badge">持久化 · Vite Dev Server</span>
          </div>
        </div>
        <el-button
            :loading="devBusy === 'pick'"
            :disabled="!!busy || !!devBusy"
            @click="openAddDevDialog"
          >
            <template #icon><SolarIcon name="folder-open" /></template>
            添加开发插件
        </el-button>
      </header>
      <div class="plugin-manage">
        <p class="plugin-dev-desc">
          登记包含 <code>plugin.json</code> 的本机目录（可一次选择多个目录），重启 VBox 后仍会保留。填写 Vite
          等开发服务器地址（如 <code>http://localhost:5173</code>）时直接从 dev server
          加载并保留 HMR，无需每次 build；留空则读取目录中的构建产物。保存
          <code>plugin.json</code> 或重新构建入口后会自动刷新清单并重载插件页。
        </p>
        <HintBar v-if="devError" variant="error">读取开发插件失败：{{ devError }}</HintBar>
        <ul v-if="hiddenRepoRows.length || devSessions.length" class="plugin-dev-list">
          <li
            v-for="row in hiddenRepoRows"
            :key="`hidden:${row.entry.source}:${row.entry.id}`"
            class="plugin-dev-row"
          >
            <div class="plugin-dev-summary">
              <div class="plugin-icon plugin-dev-icon">
                <img v-if="row.icon" :src="row.icon" :alt="row.entry.name" />
                <SolarIcon v-else name="box" :size="22" />
              </div>
              <div class="plugin-dev-main">
                <div class="plugin-title-line">
                  <span class="plugin-name">{{ row.entry.name }}</span>
                  <span v-if="row.entry.latest" class="plugin-version">
                    v{{ row.entry.latest.version }}
                  </span>
                  <span class="plugin-badge">插件库演示</span>
                  <span
                    class="plugin-status"
                    :class="storeStatusClass(row.entry)"
                  >
                    <span class="plugin-status-dot" />
                    {{ storeStatusText(row.entry) }}
                  </span>
                </div>
                <p class="plugin-dev-meta">
                  {{ storeMetaText(row.entry) }} · 更新跟随插件库
                </p>
                <p v-if="row.entry.summary" class="plugin-store-desc">
                  {{ row.entry.summary }}
                </p>
                <HintBar v-if="!row.entry.latest" variant="warning">
                  当前 VBox SDK 没有兼容版本。
                </HintBar>
              </div>
            </div>
            <div class="plugin-dev-row-actions">
              <el-button
                v-if="row.entry.latest && !row.installed"
                type="primary"
                :loading="repoEntryBusy(row.entry)"
                :disabled="repoEntryDisabled(row.entry)"
                @click="installFromRepo(row.entry)"
              >
                <template #icon><SolarIcon name="download" /></template>
                安装
              </el-button>
              <el-button
                v-else-if="row.entry.latest && row.entry.updateAvailable && row.installed"
                type="primary"
                :loading="repoEntryBusy(row.entry)"
                :disabled="repoEntryDisabled(row.entry)"
                @click="installFromRepo(row.entry)"
              >
                <template #icon><SolarIcon name="download" /></template>
                更新
              </el-button>
              <template v-if="row.installed">
                <div class="plugin-switch">
                  <span class="plugin-switch-label">
                    {{ row.installed.enabled ? '启用中' : '已停用' }}
                  </span>
                  <el-switch
                    :model-value="row.installed.enabled"
                    :disabled="overview.disabled || !!busy"
                    :aria-label="`启用或停用 ${row.entry.name}`"
                    @change="(value) => onToggleEntry(row, Boolean(value))"
                  />
                </div>
                <el-button
                  link
                  type="primary"
                  :disabled="!row.installed.enabled"
                  @click="openInstalledPlugin(row.installed)"
                >
                  <template #icon><SolarIcon name="square-arrow-right-up" /></template>
                  打开
                </el-button>
                <el-button
                  link
                  type="danger"
                  :loading="busy === `remove:${row.entry.id}`"
                  :disabled="!!busy"
                  @click="uninstallEntry(row)"
                >
                  卸载
                </el-button>
              </template>
            </div>
          </li>
          <li v-for="dev in devSessions" :key="dev.key" class="plugin-dev-row">
            <div class="plugin-dev-summary">
              <div class="plugin-icon plugin-dev-icon">
                <img v-if="dev.icon" :src="iconSrc(dev.icon)" :alt="dev.name" />
                <SolarIcon v-else name="box" :size="22" />
              </div>
              <div class="plugin-dev-main">
                <div class="plugin-title-line">
                  <span class="plugin-name">{{ dev.name || '（清单不可用）' }}</span>
                  <span v-if="dev.version" class="plugin-version">v{{ dev.version }}</span>
                  <span class="plugin-badge">开发中</span>
                  <span v-if="dev.devServer" class="plugin-badge">Vite · {{ dev.devServer }}</span>
                  <span v-if="!dev.enabled" class="plugin-badge is-off">已停用</span>
                  <span v-if="!dev.available" class="plugin-badge is-off">不可用</span>
                  <span v-if="dev.contributes.nav.length" class="plugin-badge">
                    {{ dev.contributes.nav.length }} 个导航入口
                  </span>
                </div>
                <p class="plugin-dev-meta">
                  {{ dev.pluginId || '—' }} · {{ dev.entry || '—' }} ·
                  {{ dev.devServer ? '开发服务器模式（HMR）' : '目录静态文件模式' }}
                </p>
                <p class="plugin-dev-path" :title="dev.root">{{ dev.root }}</p>
                <HintBar v-if="dev.error" variant="error">{{ dev.error }}</HintBar>
                <div v-if="dev.permissions.length" class="plugin-tags">
                  <span v-for="permission in dev.permissions" :key="permission" class="plugin-tag">
                    {{ permissionLabel(permission) }}
                  </span>
                </div>
              </div>
            </div>
            <div class="plugin-dev-row-actions">
              <el-button
                link
                type="primary"
                :disabled="!dev.enabled || !dev.available"
                @click="openDev(dev)"
              >
                <template #icon><SolarIcon name="square-arrow-right-up" /></template>
                打开
              </el-button>
              <el-button
                link
                :disabled="!!busy || !!devBusy"
                @click="openEditDevDialog(dev)"
              >
                开发地址
              </el-button>
              <el-button
                link
                :loading="devBusy === `refresh:${dev.key}`"
                :disabled="!!busy || !!devBusy"
                @click="refreshDev(dev)"
              >
                刷新清单
              </el-button>
              <el-button
                link
                type="danger"
                :loading="devBusy === `close:${dev.key}`"
                :disabled="!!busy || !!devBusy"
                @click="closeDev(dev)"
              >
                移除
              </el-button>
              <div class="plugin-switch">
                <span class="plugin-switch-label">{{ dev.enabled ? '启用中' : '已停用' }}</span>
                <el-switch
                  :model-value="dev.enabled"
                  :disabled="overview.disabled || !!busy || !!devBusy"
                  :aria-label="`启用或停用 ${dev.name || dev.root}`"
                  @change="(value) => toggleDevEnabled(dev, Boolean(value))"
                />
              </div>
            </div>
          </li>
        </ul>
        <p v-else class="plugin-dev-empty">
          还没有开发中的插件。点击「添加开发插件」，选择包含 <code>plugin.json</code>
          的文件夹（可多选）；如果使用 Vite，请填写 <code>npm run dev</code> 的本地地址。
        </p>
      </div>
    </section>


    <el-dialog
      v-model="docsOpen"
      title="插件开发文档"
      width="min(1080px, 94vw)"
      top="4vh"
      append-to-body
      destroy-on-close
    >
      <div class="plugin-docs-dialog-body">
        <PluginDocsSection embedded />
      </div>
    </el-dialog>

    <el-dialog
      v-model="previewOpen"
      title="安装插件"
      width="560px"
      :close-on-click-modal="false"
      @closed="onPreviewClosed"
    >
      <div v-if="preview" class="preview-body">
        <div class="preview-head">
          <div class="plugin-icon is-large">
            <img v-if="preview.icon" :src="iconSrc(preview.icon)" :alt="preview.name" />
            <SolarIcon v-else name="box" :size="26" />
          </div>
          <div class="preview-title-text">
            <h3 class="preview-name">
              {{ preview.name }}
              <span class="plugin-version">v{{ preview.version }}</span>
            </h3>
            <p class="preview-sub">{{ metaText(preview) }}</p>
          </div>
        </div>

        <HintBar v-if="preview.isUpdate" :variant="preview.isDowngrade ? 'warning' : 'info'">
          <template v-if="preview.isDowngrade">
            即将把已安装的 v{{ preview.oldVersion }} 降级到 v{{ preview.version }}。
          </template>
          <template v-else>
            将把已安装的 v{{ preview.oldVersion }} 更新到 v{{ preview.version }}。
          </template>
        </HintBar>

        <HintBar
          v-if="preview.isUpdate && (preview.addedPermissions.length || preview.addedNet.length)"
          variant="warning"
        >
          本次更新新增了权限或可访问主机，请确认后再安装。
        </HintBar>

        <div class="preview-grid">
          <span class="preview-grid-label">插件 ID</span>
          <span class="preview-grid-value">{{ preview.id }}</span>
          <span class="preview-grid-label">入口页面</span>
          <span class="preview-grid-value">{{ preview.entry }}</span>
          <span class="preview-grid-label">安装来源</span>
          <span class="preview-grid-value is-break">{{ sourceText(preview.source) }}</span>
          <span class="preview-grid-label">包大小</span>
          <span class="preview-grid-value">{{ formatSize(preview.size) }}</span>
          <span class="preview-grid-label">作者</span>
          <span class="preview-grid-value">{{ preview.author || '未提供' }}</span>
          <span class="preview-grid-label">导航入口</span>
          <span class="preview-grid-value">{{ navText(preview) }}</span>
        </div>

        <div class="preview-block">
          <p class="preview-label">
            申请权限
            <span v-if="preview.isUpdate && preview.addedPermissions.length" class="preview-new">
              新增 {{ preview.addedPermissions.length }} 项
            </span>
          </p>
          <div v-if="preview.permissions.length" class="plugin-tags">
            <span
              v-for="permission in preview.permissions"
              :key="permission"
              class="plugin-tag"
              :class="{ 'is-new': isNewPermission(permission) }"
            >
              {{ permissionLabel(permission) }}
            </span>
          </div>
          <span v-else class="preview-none">无</span>
        </div>

        <div class="preview-block">
          <p class="preview-label">
            可访问主机
            <span v-if="preview.isUpdate && preview.addedNet.length" class="preview-new">
              新增 {{ preview.addedNet.length }} 个
            </span>
          </p>
          <div v-if="preview.net.length" class="preview-hosts">
            <span
              v-for="host in preview.net"
              :key="host"
              class="preview-host"
              :class="{ 'is-new': isNewNet(host) }"
            >
              {{ host }}
            </span>
          </div>
          <span v-else class="preview-none">无</span>
        </div>

        <div v-if="preview.description" class="preview-block">
          <p class="preview-label">插件说明</p>
          <p class="preview-desc">{{ preview.description }}</p>
        </div>

        <p class="preview-note">
          安装后可在本页启用、停用或卸载。停用会保留插件数据，卸载会删除插件程序和本地数据。
        </p>
      </div>

      <template #footer>
        <el-button :disabled="busy === 'commit'" @click="cancelPreview">取消</el-button>
        <el-button
          type="primary"
          :loading="busy === 'commit'"
          :disabled="busy === 'cancel'"
          @click="confirmInstall"
        >
          {{ previewPrimaryText }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="remoteOpen"
      title="网络安装"
      width="520px"
      :close-on-click-modal="!remoteBusy"
      :close-on-press-escape="!remoteBusy"
      :show-close="!remoteBusy"
    >
      <div class="remote-body">
        <p class="remote-hint">
          填写插件包的 HTTPS 直链。下载后会先校验清单与包内容，再弹出确认框。
        </p>
        <label class="remote-label" for="vbox-ext-url">插件包地址</label>
        <el-input
          id="vbox-ext-url"
          v-model="remoteUrl"
          placeholder="https://example.com/plugin.vboxpkg"
          clearable
          :disabled="remoteBusy"
        />
        <label class="remote-label" for="vbox-ext-sha">SHA-256（可选）</label>
        <el-input
          id="vbox-ext-sha"
          v-model="remoteSha"
          placeholder="64 位十六进制校验值"
          clearable
          :disabled="remoteBusy"
        />
        <p class="remote-hint">仅接受 https:// 地址，插件包上限 50 MB。</p>
      </div>
      <template #footer>
        <el-button :disabled="remoteBusy" @click="remoteOpen = false">取消</el-button>
        <el-button
          type="primary"
          :loading="remoteBusy"
          :disabled="!canRemoteSubmit"
          @click="submitRemoteInstall"
        >
          下载并校验
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="repoDialogOpen"
      title="添加插件仓库"
      width="560px"
      :close-on-click-modal="!repoAddBusy"
      :close-on-press-escape="!repoAddBusy"
      :show-close="!repoAddBusy"
    >
      <div class="remote-body">
        <p class="remote-hint">
          填写插件仓库索引的 HTTPS 地址，或直接填写 GitHub 仓库地址（自动读取
          <code>main</code> 分支的 <code>catalog/index.json</code>）。
        </p>
        <label class="remote-label" for="vbox-repo-url">仓库地址</label>
        <el-input
          id="vbox-repo-url"
          v-model="repoUrlInput"
          placeholder="https://github.com/owner/repo"
          clearable
          :disabled="repoAddBusy"
        />
        <p class="remote-hint">最多添加 5 个自定义仓库，官方插件库始终内置。</p>
      </div>
      <template #footer>
        <el-button :disabled="repoAddBusy" @click="repoDialogOpen = false">取消</el-button>
        <el-button
          type="primary"
          :loading="repoAddBusy"
          :disabled="!canAddRepo"
          @click="submitRepoAdd"
        >
          添加
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="devDialogOpen"
      :title="devDialogTitle"
      width="560px"
      :close-on-click-modal="!devDialogBusy"
      :close-on-press-escape="!devDialogBusy"
      :show-close="!devDialogBusy"
    >
      <div class="remote-body">
        <template v-if="devDialogMode === 'add'">
          <label class="remote-label" for="vbox-dev-path">开发目录（每行一个，可同时添加多个）</label>
          <div class="dev-dialog-path">
            <el-input
              id="vbox-dev-path"
              v-model="devDialogPath"
              type="textarea"
              :rows="3"
              resize="vertical"
              placeholder="包含 plugin.json 的项目目录；可点击「选择目录」一次选择多个，或每行填写一个目录"
              :disabled="devDialogBusy"
            />
            <el-button :disabled="devDialogBusy" @click="pickDevDialogDirs">选择目录</el-button>
          </div>
        </template>
        <template v-else>
          <p class="remote-hint">目录：<code>{{ devDialogPath }}</code></p>
        </template>
        <label class="remote-label" for="vbox-dev-server">Dev Server 地址（可选）</label>
        <el-input
          id="vbox-dev-server"
          v-model="devDialogServer"
          placeholder="http://localhost:5173"
          clearable
          :disabled="devDialogBusy"
        />
        <p class="remote-hint">
          仅支持 <code>http://localhost</code> 或 <code>http://127.0.0.1</code>（可省略
          <code>http://</code>）。留空时优先使用 <code>plugin.json</code> 的
          <code>dev.url</code>，否则加载目录中的 <code>dist</code> 构建产物。一次添加多个目录时请留空，
          添加后可在列表中逐个设置。
        </p>
      </div>
      <template #footer>
        <el-button :disabled="devDialogBusy" @click="devDialogOpen = false">取消</el-button>
        <el-button
          type="primary"
          :loading="devDialogBusy"
          :disabled="!canSubmitDevDialog"
          @click="submitDevDialog"
        >
          {{ devDialogMode === 'add' ? '添加' : '保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>

/* 保留：开发弹窗 textarea / 按钮 flex 布局，本弹窗特有 */
.plugin-manager {
  scroll-margin-top: 64px;
}

.plugin-count {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}

.plugin-help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease),
    color 0.16s var(--ease);
}

.plugin-help:hover {
  background: var(--surface-2);
  color: var(--text);
}

.plugin-help:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.plugin-head-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.plugin-manage {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.plugin-manage code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 11.5px;
}

.plugin-store-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.plugin-repo {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plugin-repo + .plugin-repo {
  margin-top: 4px;
  padding-top: 10px;
  border-top: 1px solid var(--border-lighter);
}

.plugin-repo-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.plugin-repo-source {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.plugin-repo-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-strong);
}

.plugin-repo-url {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
  overflow-wrap: anywhere;
}

.plugin-store-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.plugin-store-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--border-lighter);
}

.plugin-store-row:last-child {
  border-bottom: none;
}

.plugin-store-row .plugin-icon {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
}

.plugin-extra-installed {
  margin-top: 4px;
  border-top: 1px solid var(--border-lighter);
}

.plugin-store-empty {
  margin: 0;
  padding: 12px 0 2px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
  text-align: center;
}

.plugin-store-main {
  min-width: 0;
  flex: 1;
}

.plugin-store-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.plugin-store-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
}

.plugin-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-muted);
}

.plugin-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.plugin-status.is-on {
  color: var(--success);
}

.plugin-status.is-update {
  color: var(--accent);
}

.plugin-status.is-error {
  color: var(--danger);
}

.plugin-store-meta {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  word-break: break-word;
}

.plugin-store-desc {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.plugin-store-row .plugin-tags {
  margin-top: 6px;
}

.plugin-store-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-2);
  flex: none;
}

.plugin-store-side .plugin-switch {
  margin-left: 0;
}

.plugin-store-side .plugin-row-actions {
  margin-top: 0;
}

.plugin-dev-badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  border-radius: var(--radius-pill);
  background: var(--accent-weak);
  color: var(--accent);
  font-size: 11px;
  line-height: 1;
}

.plugin-dev-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.plugin-dev-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.plugin-dev-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--border-lighter);
}

.plugin-dev-row:last-child {
  border-bottom: none;
}

.plugin-dev-row .plugin-badge {
  height: auto;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.2;
}

.plugin-dev-row .plugin-badge.is-off {
  color: var(--warning);
}

.plugin-dev-summary {
  display: flex;
  flex: 1;
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
}

.plugin-dev-icon {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
}

.plugin-dev-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.plugin-dev-meta {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.plugin-dev-path {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
  overflow-wrap: anywhere;
}

.plugin-dev-row-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 6px;
}

.plugin-dev-row-actions .el-button {
  margin-left: 0;
}

.dev-dialog-path {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.dev-dialog-path :deep(.el-textarea) {
  flex: 1 1 auto;
}

.dev-dialog-path :deep(.el-button) {
  flex: none;
}

.plugin-dev-empty {
  margin: 0;
  padding: 10px 0 2px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
  text-align: center;
}

.plugin-loading {
  padding: var(--space-5) 0;
  color: var(--text-muted);
  font-size: 13px;
  text-align: center;
}

.plugin-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: 28px 16px;
  border: 1px dashed var(--edge);
  border-radius: var(--radius-md);
  text-align: center;
}

.plugin-empty-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: var(--surface-2);
  color: var(--text-muted);
}

.plugin-empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
}

.plugin-empty-desc {
  margin: 0;
  max-width: 46ch;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
}

.plugin-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.plugin-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.plugin-row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.plugin-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  overflow: hidden;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-muted);
}

.plugin-icon.is-large {
  width: 48px;
  height: 48px;
}

.plugin-icon img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.plugin-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.plugin-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.plugin-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-strong);
  overflow-wrap: anywhere;
}

.plugin-version {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.plugin-badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 7px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1;
}

.plugin-badge.is-off {
  border-color: var(--warning);
  background: var(--warning-weak);
  color: var(--warning);
}

.plugin-badge.is-update {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
}

.plugin-home {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  cursor: pointer;
}

.plugin-home:hover {
  text-decoration: underline;
}

.plugin-meta {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.plugin-desc {
  margin: 0;
  max-width: 72ch;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-regular);
  overflow-wrap: anywhere;
}

.plugin-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.plugin-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--border-lighter);
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.plugin-tag.is-muted {
  color: var(--text-faint);
}

.plugin-tag.is-new {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
}

.plugin-row-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-top: 2px;
}

.plugin-row-actions .el-button {
  margin-left: 0;
}

.plugin-row-actions--end {
  justify-content: flex-end;
}

.plugin-switch {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.plugin-switch-label {
  font-size: 12px;
  color: var(--text-muted);
}

.plugin-details {
  margin-top: 4px;
  padding: 10px 12px;
  overflow-x: auto;
  border: 1px solid var(--border-lighter);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.plugin-docs-dialog-body {
  max-height: calc(100vh - 180px);
  padding-right: 4px;
  overflow-y: auto;
}

/* —— 安装确认框 —— */
.preview-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.preview-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.preview-title-text {
  min-width: 0;
}

.preview-name {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-strong);
}

.preview-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.preview-grid {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 14px;
  font-size: 12px;
}

.preview-grid-label {
  color: var(--text-muted);
}

.preview-grid-value {
  color: var(--text-regular);
  overflow-wrap: anywhere;
}

.preview-block {
  min-width: 0;
}

.preview-label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-regular);
}

.preview-new {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent);
}

.preview-none {
  font-size: 12px;
  color: var(--text-faint);
}

.preview-hosts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.preview-host {
  padding: 1px 6px;
  border: 1px solid var(--border-lighter);
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--text-regular);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.preview-host.is-new {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
}

.preview-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-regular);
  overflow-wrap: anywhere;
}

.preview-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
}

/* —— 网络安装框 —— */
.remote-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.remote-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
}

.remote-label {
  margin-top: 6px;
  font-size: 13px;
  color: var(--text-regular);
}

@media (max-width: 640px) {
  .plugin-row {
    gap: 10px;
  }

  .plugin-switch {
    margin-left: 0;
  }
}
</style>
