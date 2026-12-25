<!-- 设置页 · 网络代理：出网代理模式（系统 / 直连 / 自定义）三选一 + 独立的 GitHub 国内代理开关（多线路可选、可测速） -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import SolarIcon from '@/components/SolarIcon.vue'
import HintBar from '@/components/HintBar.vue'
import * as api from '@/api'
import { useUiStore } from '@/store/ui'
import type {
  GithubMirrorInfo,
  GithubProxyTestResult,
  NetworkMode,
  NetworkPrefs,
} from '@/types'

const ui = useUiStore()

/** 出网代理模式（三选一）；GitHub 国内代理是独立开关，不在此列 */
const PROXY_MODES: { value: NetworkMode; label: string; desc: string }[] = [
  {
    value: 'system',
    label: '系统代理',
    desc: '跟随系统 / 环境变量中的代理设置，未检测到代理时直连',
  },
  {
    value: 'direct',
    label: '直连',
    desc: '普通请求直接连接，不使用任何代理',
  },
  {
    value: 'custom',
    label: '自定义代理',
    desc: '普通请求统一走指定的 HTTP(S) 代理服务器',
  },
]

const prefs = ref<NetworkPrefs>({
  mode: 'direct',
  customProxy: '',
  githubProxy: true,
  githubMirror: 'gh-proxy',
  systemProxy: null,
  activeProxy: null,
  githubMirrors: [],
})
/** 当前出网模式选择（选择「自定义」但尚未填写地址时可能暂时不同于已保存值） */
const selectedMode = ref<NetworkMode>('direct')
const customProxy = ref('')
/** GitHub 国内代理独立开关 / 线路 / 测速结果 */
const githubProxy = ref(true)
const githubMirror = ref('gh-proxy')
const mirrorResults = ref<Record<string, GithubProxyTestResult>>({})
const loading = ref(false)
const saving = ref(false)
const testing = ref(false)

const mirrorList = computed<GithubMirrorInfo[]>(() => prefs.value.githubMirrors)

function modeLabel(mode: NetworkMode): string {
  return PROXY_MODES.find((item) => item.value === mode)?.label ?? '网络代理'
}

function mirrorName(id: string): string {
  return mirrorList.value.find((item) => item.id === id)?.name ?? id
}

function formatSpeed(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return '—'
  if (kbps >= 1024) return `${(kbps / 1024).toFixed(2)} MB/s`
  return `${Math.max(1, Math.round(kbps))} KB/s`
}

function resultText(result: GithubProxyTestResult): string {
  if (!result.ok) {
    const err = result.error ?? ''
    if (err.includes('超时')) return '超时'
    if (/^HTTP \d+/.test(err)) return err
    return '不可用'
  }
  return `${Math.round(result.totalMs)}ms · ${formatSpeed(result.speedKbps)}`
}

function resultTitle(result: GithubProxyTestResult): string {
  if (!result.ok) return result.error ?? '测速失败'
  return `${result.name}：总耗时 ${Math.round(result.totalMs)}ms，首字节 ${Math.round(
    result.latencyMs,
  )}ms，速度 ${formatSpeed(result.speedKbps)}`
}

async function load() {
  if (loading.value) return
  loading.value = true
  try {
    const res = await api.networkPrefs()
    prefs.value = res
    selectedMode.value = res.mode
    customProxy.value = res.customProxy
    githubProxy.value = res.githubProxy
    githubMirror.value = res.githubMirror
  } catch (e) {
    ui.notify('读取网络代理设置失败：' + api.formatError(e), 'error')
  } finally {
    loading.value = false
  }
}

/**
 * 统一保存入口：成功返回 true 并同步本地状态；失败返回 false（由调用方决定是否回滚）。
 * syncMode=false 时只更新 GitHub 代理相关字段，不打断用户正在编辑的模式 / 自定义地址草稿。
 */
async function persist(options: {
  mode: NetworkMode
  customProxy: string
  githubProxy: boolean
  githubMirror: string
  syncMode?: boolean
  message?: string
}): Promise<boolean> {
  if (saving.value) return false
  saving.value = true
  try {
    const res = await api.networkSetPrefs({
      mode: options.mode,
      customProxy: options.customProxy,
      githubProxy: options.githubProxy,
      githubMirror: options.githubMirror,
    })
    prefs.value = res
    githubProxy.value = res.githubProxy
    githubMirror.value = res.githubMirror
    if (options.syncMode !== false) {
      selectedMode.value = res.mode
      customProxy.value = res.customProxy
    }
    ui.notify(options.message ?? `${modeLabel(res.mode)}已应用`, 'success')
    return true
  } catch (e) {
    ui.notify('保存网络代理失败：' + api.formatError(e), 'error')
    return false
  } finally {
    saving.value = false
  }
}

async function onModeChange(value: string | number | boolean | undefined) {
  if (typeof value !== 'string') return
  const mode = value as NetworkMode
  if (!PROXY_MODES.some((item) => item.value === mode)) return
  const previous = selectedMode.value
  selectedMode.value = mode
  if (mode === 'custom' && !customProxy.value.trim()) {
    ui.notify('请填写自定义代理地址后保存', 'info')
    return
  }
  const ok = await persist({
    mode,
    customProxy: customProxy.value,
    githubProxy: githubProxy.value,
    githubMirror: githubMirror.value,
    syncMode: true,
  })
  if (!ok) selectedMode.value = previous
}

function saveCustom() {
  if (saving.value) return
  if (!customProxy.value.trim()) {
    ui.notify('请填写自定义代理地址，例如 http://127.0.0.1:7890', 'warning')
    return
  }
  void persist({
    mode: 'custom',
    customProxy: customProxy.value,
    githubProxy: githubProxy.value,
    githubMirror: githubMirror.value,
    syncMode: true,
  })
}

async function onGithubProxyChange(value: string | number | boolean) {
  if (saving.value) return
  const enabled = Boolean(value)
  const previous = githubProxy.value
  githubProxy.value = enabled
  const ok = await persist({
    // 独立开关只改 GitHub 字段，沿用已保存的出网模式，不把未保存的自定义草稿一起提交。
    mode: prefs.value.mode,
    customProxy: prefs.value.customProxy,
    githubProxy: enabled,
    githubMirror: githubMirror.value,
    syncMode: false,
    message: enabled
      ? `已开启 GitHub 国内代理（${mirrorName(githubMirror.value)}）`
      : '已关闭 GitHub 国内代理',
  })
  if (!ok) githubProxy.value = previous
}

async function onMirrorChange(value: string) {
  if (saving.value || loading.value || value === githubMirror.value) return
  const previous = githubMirror.value
  githubMirror.value = value
  const ok = await persist({
    mode: prefs.value.mode,
    customProxy: prefs.value.customProxy,
    githubProxy: githubProxy.value,
    githubMirror: value,
    syncMode: false,
    message: `GitHub 代理线路已切换：${mirrorName(value)}`,
  })
  if (!ok) githubMirror.value = previous
}

async function testMirrors() {
  if (testing.value || !mirrorList.value.length) return
  testing.value = true
  try {
    const results = await api.githubProxyTest()
    const map: Record<string, GithubProxyTestResult> = {}
    for (const item of results) {
      if (item.id) map[item.id] = item
    }
    mirrorResults.value = map
    const best = fastestMirror.value
    ui.notify(
      best
        ? `测速完成：${best.name} 最快（${Math.round(best.totalMs)}ms · ${formatSpeed(best.speedKbps)}）`
        : '测速完成：线路均不可用或超时，请检查网络后重试',
      best ? 'success' : 'warning',
    )
  } catch (e) {
    ui.notify('GitHub 代理测速失败：' + api.formatError(e), 'error')
  } finally {
    testing.value = false
  }
}

const fastestMirror = computed<GithubProxyTestResult | null>(() => {
  let best: GithubProxyTestResult | null = null
  for (const result of Object.values(mirrorResults.value)) {
    if (!result.ok) continue
    if (!best || result.totalMs < best.totalMs) best = result
  }
  return best
})

const fastestMirrorId = computed(() => fastestMirror.value?.id ?? '')

const statusText = computed(() => {
  switch (selectedMode.value) {
    case 'system':
      return prefs.value.systemProxy
        ? `已检测到系统代理：${prefs.value.systemProxy}`
        : '未检测到系统代理，普通请求将直接连接'
    case 'direct':
      return '当前为直连：普通请求不经过任何代理'
    case 'custom':
      return customProxy.value.trim()
        ? `普通请求将走自定义代理：${customProxy.value.trim()}`
        : '填写代理地址并保存后生效'
  }
})

const githubProxySummary = computed(() => {
  if (!githubProxy.value) {
    return '已关闭：GitHub 请求跟随上方出网代理模式，不做镜像改写'
  }
  return `已开启：GitHub 请求走 ${mirrorName(githubMirror.value)}（国内镜像直连），其余请求按上方代理模式`
})

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="settings-section" aria-labelledby="settings-network-proxy">
    <header class="section-head">
      <div class="section-head-text">
        <h2 id="settings-network-proxy" class="section-title">网络代理</h2>
        <p class="section-desc">
          选择 VBox 的出网方式，并可单独为 GitHub 请求开启国内代理线路与测速。
        </p>
      </div>
      <el-button
        text
        size="small"
        :loading="loading"
        :disabled="saving"
        aria-label="刷新网络代理设置"
        @click="load"
      >
        <template #icon><SolarIcon name="refresh" /></template>
        刷新
      </el-button>
    </header>

    <HintBar v-if="api.demoMode">
      浏览器演示模式：代理设置仅保存在本地预览，测速结果为演示数据，不会真正改变网络请求。
    </HintBar>

    <div class="field">
      <span class="field-label">出网代理模式</span>
      <el-radio-group
        class="proxy-modes"
        :model-value="selectedMode"
        :disabled="loading || saving"
        aria-label="出网代理模式"
        @change="onModeChange"
      >
        <el-radio
          v-for="item in PROXY_MODES"
          :key="item.value"
          :value="item.value"
          class="proxy-mode"
          :class="{ 'is-active': selectedMode === item.value }"
        >
          <span class="proxy-mode__body">
            <span class="proxy-mode__label">{{ item.label }}</span>
            <span class="proxy-mode__desc">{{ item.desc }}</span>
          </span>
        </el-radio>
      </el-radio-group>
    </div>

    <div v-if="selectedMode === 'custom'" class="field">
      <label class="field-label" for="network-custom-proxy">自定义代理地址</label>
      <div class="proxy-custom-row">
        <el-input
          id="network-custom-proxy"
          v-model="customProxy"
          placeholder="http://127.0.0.1:7890"
          clearable
          :disabled="saving"
          @keyup.enter="saveCustom"
        />
        <el-button type="primary" :loading="saving" @click="saveCustom">保存并应用</el-button>
      </div>
      <p class="field-hint">
        仅支持 HTTP(S) 代理，可省略 http://（例如 127.0.0.1:7890）；需要认证时可写
        http://user:pass@host:port。
      </p>
    </div>

    <p
      class="proxy-status"
      :class="{ 'is-muted': selectedMode === 'custom' && !customProxy.trim() }"
      role="status"
    >
      <SolarIcon name="info-circle" :size="15" aria-hidden="true" />
      <span>{{ statusText }}</span>
    </p>

    <!-- GitHub 国内代理：独立开关 + 多线路 + 测速 -->
    <div class="github-card" :class="{ 'is-active': githubProxy }">
      <div class="github-card__head">
        <div class="github-card__text">
          <span class="github-card__title">GitHub 国内代理</span>
          <p class="github-card__desc">
            独立于上方出网模式：开启后应用更新、插件仓库 / 安装包、FFmpeg、GitHub
            上的配置与 jar 等请求优先走所选国内镜像，其余请求仍按上方模式出网。
          </p>
          <p class="github-card__status">{{ githubProxySummary }}</p>
        </div>
        <el-switch
          :model-value="githubProxy"
          :disabled="loading || saving"
          aria-label="GitHub 国内代理"
          @change="onGithubProxyChange"
        />
      </div>

      <div class="github-mirrors">
        <div class="github-mirrors__toolbar">
          <span class="field-label">国内代理线路</span>
          <span class="github-mirrors__spacer" />
          <el-button
            size="small"
            :loading="testing"
            :disabled="loading || saving || !mirrorList.length"
            aria-label="GitHub 国内代理测速"
            @click="testMirrors"
          >
            <template #icon><SolarIcon name="playback-speed" /></template>
            {{ testing ? '测速中…' : '测速' }}
          </el-button>
        </div>

        <div class="mirror-list" role="radiogroup" aria-label="GitHub 国内代理线路">
          <button
            v-for="mirror in mirrorList"
            :key="mirror.id"
            type="button"
            class="mirror-row"
            :class="{ 'is-active': githubMirror === mirror.id }"
            role="radio"
            :aria-checked="githubMirror === mirror.id"
            :disabled="loading || saving"
            @click="onMirrorChange(mirror.id)"
          >
            <span class="mirror-radio" aria-hidden="true"><span /></span>
            <span class="mirror-row__body">
              <span class="mirror-row__main">
                <span class="mirror-row__name">{{ mirror.name }}</span>
                <span class="mirror-row__note">{{ mirror.note }}</span>
                <span
                  v-if="fastestMirrorId === mirror.id"
                  class="mirror-tag mirror-tag--fast"
                >
                  最快
                </span>
                <span
                  v-if="githubMirror === mirror.id && githubProxy"
                  class="mirror-tag"
                >
                  使用中
                </span>
              </span>
              <span class="mirror-row__prefix">{{ mirror.prefix }}</span>
            </span>
            <span
              v-if="mirrorResults[mirror.id]"
              class="mirror-result"
              :class="mirrorResults[mirror.id].ok ? 'is-ok' : 'is-bad'"
              :title="resultTitle(mirrorResults[mirror.id])"
            >
              {{ resultText(mirrorResults[mirror.id]) }}
            </span>
          </button>
        </div>

        <p class="field-hint">
          测速会用各线路下载同一份约 76KB 的测试文件，显示总耗时与下载速度，结果仅反映当前网络；最快线路自动标记。未测速时使用所选线路，失败会回退 GitHub 直连。
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.proxy-modes {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-2);
  width: 100%;
}

.proxy-mode {
  display: flex;
  align-items: flex-start;
  width: 100%;
  height: auto;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border-lighter);
  border-radius: var(--radius-sm);
  background: var(--surface);
  white-space: normal;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease,
    background-color 0.16s ease;
}

.proxy-mode:hover {
  border-color: var(--accent-hover);
}

/* 玻璃模式下单选卡片也透出背景，和透明卡片/半透明控件保持一致 */
html.glass-on .proxy-mode {
  background: var(--glass-control-bg);
  backdrop-filter: blur(10px) saturate(1.05);
  -webkit-backdrop-filter: blur(10px) saturate(1.05);
}

.proxy-mode.is-active {
  border-color: var(--accent);
  box-shadow:
    0 0 0 1px var(--accent),
    var(--ring);
}

.proxy-mode :deep(.el-radio__input) {
  margin-top: 3px;
}

.proxy-mode :deep(.el-radio__label) {
  display: block;
  flex: 1;
  min-width: 0;
  padding-left: var(--space-2);
  color: var(--text-regular);
  white-space: normal;
}

.proxy-mode.is-active :deep(.el-radio__label) {
  color: var(--text);
}

.proxy-mode__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.proxy-mode__label {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-strong);
}

.proxy-mode__desc {
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}

.proxy-custom-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.proxy-custom-row .el-input {
  flex: 1;
  min-width: 220px;
}

.proxy-status {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin: 0 0 var(--space-4);
  padding: 0;
  background: transparent;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.proxy-status.is-muted {
  color: var(--text-muted);
}

/* GitHub 国内代理：平铺在设置卡片内，不用额外的大色块容器 */
.github-card {
  padding-top: var(--space-4);
  border-top: 1px solid var(--border-lighter);
  background: transparent;
}

.github-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.github-card__head .el-switch {
  flex: none;
  margin-top: 2px;
}

.github-card__text {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.github-card__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-strong);
}

.github-card__desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
}

.github-card__status {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.github-mirrors {
  margin-top: var(--space-3);
}

.github-mirrors__toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.github-mirrors__spacer {
  flex: 1;
}

.mirror-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border-lighter);
}

.mirror-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: 8px 6px;
  border: 0;
  border-bottom: 1px solid var(--border-lighter);
  border-radius: 0;
  background: transparent;
  color: var(--text-regular);
  text-align: left;
  cursor: pointer;
  transition:
    box-shadow 0.16s ease,
    background-color 0.16s ease;
}

.mirror-row:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 5%, transparent);
}

.mirror-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px var(--accent);
}

.mirror-row:disabled {
  cursor: not-allowed;
  opacity: 0.65;
}

.mirror-row.is-active {
  z-index: 1;
  border-radius: var(--radius-sm);
  box-shadow: inset 0 0 0 1px var(--accent);
}

.mirror-row.is-active .mirror-row__name {
  color: var(--accent);
}

.mirror-radio {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface);
  transition: border-color 0.16s ease;
}

.mirror-radio > span {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: transparent;
}

.mirror-row.is-active .mirror-radio {
  border-color: var(--accent);
}

.mirror-row.is-active .mirror-radio > span {
  background: var(--accent);
}

html.glass-on .mirror-radio {
  background: var(--glass-control-bg);
  border-color: var(--glass-control-border);
}

.mirror-row__body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 1px;
}

.mirror-row__main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.mirror-row__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-strong);
}

.mirror-row__note {
  font-size: 11px;
  color: var(--text-muted);
}

.mirror-row__prefix {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.mirror-tag {
  padding: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  line-height: 1.5;
}

.mirror-tag--fast {
  background: transparent;
  color: var(--success);
}

.mirror-result {
  flex: none;
  min-width: 116px;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.mirror-result.is-ok {
  color: var(--success);
}

.mirror-result.is-bad {
  color: var(--danger);
}

.github-mirrors .field-hint {
  margin-top: var(--space-2);
  /* 覆盖设置页通用的 60ch 限宽，避免卡片右侧大量留白时文案提前换行 */
  max-width: none;
}
</style>
