<!-- 设置页 · 外观分区（frontend-design.md §6.8 / §4）：主题三态 + 7 套配色 + 窗口背景材质 + 背景图 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SolarIcon from '@/components/SolarIcon.vue'
import type { SolarIconName } from '@/icons/solar'
import { THEME_HUES, useUiStore } from '@/store/ui'
import type { ThemeMode, WindowBackdropMode } from '@/types'

const ui = useUiStore()
const bgInputRef = ref<HTMLInputElement | null>(null)
/** 缩放滑块拖动时只更新草稿值，松手（change）后才真正应用 */
const zoomDraft = ref(ui.zoom)
watch(
  () => ui.zoom,
  (value) => {
    zoomDraft.value = value
  },
)

/** 主题三态选项（图标全部来自 src/icons/solar.ts，Solar Linear） */
const MODE_OPTIONS: { value: ThemeMode; label: string; icon: SolarIconName }[] = [
  { value: 'system', label: '跟随系统', icon: 'monitor' },
  { value: 'light', label: '亮色', icon: 'sun' },
  { value: 'dark', label: '暗色', icon: 'moon' },
]

/** 窗口背景材质：互斥的单选效果（缩略图展示，描述用于 aria-label / title） */
const BACKDROP_OPTIONS: {
  value: WindowBackdropMode
  label: string
  desc: string
}[] = [
  { value: 'off', label: '关闭', desc: '不透明的纯色背景' },
  { value: 'acrylic', label: '亚克力', desc: '实时模糊窗口后方的桌面' },
  { value: 'mica', label: 'Mica', desc: '以桌面壁纸作为窗口背景' },
  { value: 'mica-art', label: 'Mica Art', desc: '壁纸纹理更明显的标签页材质' },
]

const backdropLabel = computed(
  () => BACKDROP_OPTIONS.find((option) => option.value === ui.backdrop)?.label ?? '关闭',
)
const showTransparency = computed(() => ui.backdrop !== 'off' || Boolean(ui.backgroundImage))
const themeSummary = computed(() => {
  const resolved = ui.resolvedMode === 'dark' ? '暗色' : '亮色'
  return ui.mode === 'system'
    ? `${ui.hueDef.label} · 跟随系统（${resolved}）`
    : `${ui.hueDef.label} · ${ui.modeLabel}`
})

/** el-radio-group 的 change 类型较宽，这里收窄到 ThemeMode */
function onModeChange(val: string | number | boolean | undefined) {
  if (val === 'system' || val === 'light' || val === 'dark') ui.setMode(val)
}

function onBackdropChange(mode: WindowBackdropMode) {
  ui.setBackdrop(mode)
}

function onTransparencyChange(val: number | number[]) {
  const value = Array.isArray(val) ? val[0] : val
  if (typeof value === 'number') ui.setBackdropTransparency(value)
}

function onZoomInput(val: number | number[]) {
  const value = Array.isArray(val) ? val[0] : val
  if (typeof value === 'number') zoomDraft.value = value
}

function onZoomChange(val: number | number[]) {
  const value = Array.isArray(val) ? val[0] : val
  if (typeof value !== 'number') return
  zoomDraft.value = value
  ui.setZoom(value)
}

function onShellOnlyChange(val: string | number | boolean) {
  ui.setBackdropShellOnly(Boolean(val))
}

function onBackgroundBlurChange(val: number | number[]) {
  const value = Array.isArray(val) ? val[0] : val
  if (typeof value === 'number') ui.setBackgroundBlur(value)
}

function onBackgroundMaskChange(val: number | number[]) {
  const value = Array.isArray(val) ? val[0] : val
  if (typeof value === 'number') ui.setBackgroundMask(value)
}

function pickBackgroundImage() {
  bgInputRef.value?.click()
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取失败'))
    reader.readAsDataURL(file)
  })
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = src
  })
}

/** 压缩/限制背景图尺寸，避免占满 localStorage */
async function compressBackgroundImage(file: File): Promise<string> {
  const raw = await readFileAsDataURL(file)
  const img = await loadImageElement(raw)
  const maxSide = 1920
  const sourceW = img.naturalWidth || img.width || 1
  const sourceH = img.naturalHeight || img.height || 1
  const scale = Math.min(1, maxSide / Math.max(sourceW, sourceH))
  const width = Math.max(1, Math.round(sourceW * scale))
  const height = Math.max(1, Math.round(sourceH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return raw
  ctx.drawImage(img, 0, 0, width, height)
  let out = ''
  for (const quality of [0.86, 0.72, 0.58]) {
    out = canvas.toDataURL('image/webp', quality)
    if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', quality)
    if (out.length <= 3_000_000) break
  }
  return out
}

async function onBackgroundFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  input.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    ui.notify('请选择图片文件', 'warning')
    return
  }
  try {
    const dataUrl = await compressBackgroundImage(file)
    ui.setBackgroundImage(dataUrl)
  } catch {
    ui.notify('读取背景图片失败', 'error')
  }
}

/** 恢复默认外观：主题模式 / 配色 / 窗口背景材质 / 背景图 */
function onResetAppearance() {
  ui.resetAppearance()
  ui.notify('已恢复默认外观', 'success')
}
</script>

<template>
  <div class="appearance-sections">
    <!-- 主题与配色 -->
    <section class="settings-card vbox-panel appearance-card" aria-labelledby="appearance-theme-title">
      <header class="section-head">
        <div class="section-head-text">
          <h3 id="appearance-theme-title" class="section-title">主题与配色</h3>
        </div>
        <div class="card-head-actions">
          <span class="card-meta">{{ themeSummary }}</span>
          <el-button text size="small" class="reset-btn" @click="onResetAppearance">
            <template #icon>
              <SolarIcon name="restart" />
            </template>
            恢复默认
          </el-button>
        </div>
      </header>
      <div class="card-body">
        <div class="field">
          <span class="field-label">主题模式</span>
          <el-radio-group :model-value="ui.mode" aria-label="主题模式" @change="onModeChange">
            <el-radio v-for="option in MODE_OPTIONS" :key="option.value" :value="option.value">
              <span class="mode-option">
                <SolarIcon :name="option.icon" aria-hidden="true" />
                {{ option.label }}
              </span>
            </el-radio>
          </el-radio-group>
        </div>
        <div class="field">
          <span class="field-label">配色</span>
          <div class="hue-grid" role="radiogroup" aria-label="配色方案">
            <button v-for="hue in THEME_HUES" :key="hue.key" type="button" class="hue-card"
              :class="{ active: ui.hue === hue.key }" role="radio" :aria-checked="ui.hue === hue.key"
              :aria-label="`配色：${hue.label}`" @click="ui.setHue(hue.key)">
              <span class="hue-colors" aria-hidden="true">
                <span v-for="(color, index) in hue.colors" :key="index" class="hue-color"
                  :style="{ backgroundColor: color }" />
              </span>
              <span class="hue-label">{{ hue.label }}</span>
              <SolarIcon v-if="ui.hue === hue.key" class="hue-check" name="check-circle" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 窗口效果 -->
    <section class="settings-card vbox-panel appearance-card" aria-labelledby="appearance-window-title">
      <header class="section-head">
        <div class="section-head-text">
          <h3 id="appearance-window-title" class="section-title">窗口效果</h3>
        </div>
        <span class="card-meta">{{ backdropLabel }}</span>
      </header>
      <div class="card-body">
        <div class="backdrop-block">
          <div class="backdrop-grid" role="radiogroup" aria-label="窗口背景效果">
            <button
              v-for="option in BACKDROP_OPTIONS"
              :key="option.value"
              type="button"
              class="backdrop-card"
              :class="{ active: ui.backdrop === option.value }"
              :data-mode="option.value"
              role="radio"
              :aria-checked="ui.backdrop === option.value"
              :aria-label="`窗口背景：${option.label}，${option.desc}`"
              :title="option.desc"
              @click="onBackdropChange(option.value)"
            >
              <span class="backdrop-preview" aria-hidden="true">
                <span class="bp-window">
                  <span class="bp-side"></span>
                  <span class="bp-main">
                    <span class="bp-bar"></span>
                    <span class="bp-card"></span>
                    <span class="bp-card bp-card--short"></span>
                  </span>
                </span>
                <SolarIcon
                  v-if="ui.backdrop === option.value"
                  class="backdrop-check"
                  name="check-circle"
                  aria-hidden="true"
                />
              </span>
              <span class="backdrop-card-label">{{ option.label }}</span>
            </button>
          </div>
          <p class="field-hint">
            亚克力、Mica 与 Mica Art 互斥；Windows 桌面端切换后会自动重启应用以应用系统材质。
          </p>
        </div>

        <div v-if="ui.backdrop !== 'off'" class="option-row">
          <div class="option-row-text">
            <span class="option-row-title">仅侧边栏与标题栏应用效果</span>
            <span class="option-row-desc">内容区保持不透明，仅窗口外壳透出系统材质。</span>
          </div>
          <el-switch
            :model-value="ui.backdropShellOnly"
            aria-label="仅侧边栏与标题栏应用效果"
            @change="onShellOnlyChange"
          />
        </div>

        <div v-if="showTransparency" class="slider-block">
          <div class="transparency-head">
            <span class="field-label">界面透明度</span>
            <span class="transparency-value">{{ ui.backdropTransparency }}%</span>
          </div>
          <div class="transparency-control">
            <span class="transparency-edge">实色</span>
            <el-slider
              :model-value="ui.backdropTransparency"
              :min="0"
              :max="100"
              :step="1"
              :show-tooltip="false"
              aria-label="界面透明度"
              @update:model-value="onTransparencyChange"
            />
            <span class="transparency-edge">通透</span>
          </div>
          <p class="field-hint">
            调整窗口材质与背景图的透出程度；暗色模式下会保留最低底雾以保证文字可读。
          </p>
        </div>
      </div>
    </section>

    <!-- 背景图片 -->
    <section class="settings-card vbox-panel appearance-card" aria-labelledby="appearance-background-title">
      <header class="section-head">
        <div class="section-head-text">
          <h3 id="appearance-background-title" class="section-title">背景图片</h3>
        </div>
        <span v-if="ui.backgroundImage" class="card-meta">已设置</span>
      </header>
      <div class="card-body">
        <template v-if="ui.backgroundImage">
          <div class="bg-current">
            <div
              class="bg-preview"
              :style="{ backgroundImage: `url(${ui.backgroundImage})` }"
              role="img"
              aria-label="当前背景图预览"
            />
            <div class="bg-current-bar">
              <span class="bg-current-hint">已自动压缩至 1920px 以内并保存在本地</span>
              <div class="bg-actions">
                <el-button size="small" @click="pickBackgroundImage">更换图片</el-button>
                <el-button size="small" @click="ui.clearBackgroundImage()">清除</el-button>
              </div>
            </div>
          </div>
          <div class="slider-block">
            <div class="transparency-head">
              <span class="field-label">背景模糊</span>
              <span class="transparency-value">{{ ui.backgroundBlur }} px</span>
            </div>
            <div class="transparency-control">
              <span class="transparency-edge">关闭</span>
              <el-slider
                :model-value="ui.backgroundBlur"
                :min="0"
                :max="40"
                :step="1"
                :show-tooltip="false"
                aria-label="背景模糊"
                @update:model-value="onBackgroundBlurChange"
              />
              <span class="transparency-edge">强</span>
            </div>
            <p class="field-hint">柔化背景细节，让前景文字更清晰。</p>
          </div>
          <div class="slider-block">
            <div class="transparency-head">
              <span class="field-label">背景遮罩</span>
              <span class="transparency-value">{{ ui.backgroundMask }}%</span>
            </div>
            <div class="transparency-control">
              <span class="transparency-edge">透明</span>
              <el-slider
                :model-value="ui.backgroundMask"
                :min="0"
                :max="100"
                :step="1"
                :show-tooltip="false"
                aria-label="背景遮罩"
                @update:model-value="onBackgroundMaskChange"
              />
              <span class="transparency-edge">浓</span>
            </div>
            <p class="field-hint">在背景图上叠加一层主题色遮罩，越浓背景越淡，文字对比度越高。</p>
          </div>
        </template>
        <button v-else type="button" class="bg-dropzone" @click="pickBackgroundImage">
          <span class="bg-dropzone-icon" aria-hidden="true">
            <SolarIcon name="monitor" :size="22" />
          </span>
          <span class="bg-dropzone-text">
            <span class="bg-dropzone-title">选择图片作为背景</span>
            <span class="bg-dropzone-desc">支持 JPG / PNG / WebP，自动压缩至 1920px 以内</span>
          </span>
          <SolarIcon class="bg-dropzone-action" name="add" :size="18" aria-hidden="true" />
        </button>
        <input
          ref="bgInputRef"
          class="bg-file-input"
          type="file"
          accept="image/*"
          aria-hidden="true"
          tabindex="-1"
          @change="onBackgroundFile"
        />
      </div>
    </section>

    <!-- 界面缩放 -->
    <section class="settings-card vbox-panel appearance-card" aria-labelledby="appearance-zoom-title">
      <header class="section-head">
        <div class="section-head-text">
          <h3 id="appearance-zoom-title" class="section-title">界面缩放</h3>
        </div>
        <span class="card-meta">{{ zoomDraft }}%</span>
      </header>
      <div class="card-body">
        <div class="slider-block">
          <div class="transparency-control">
            <span class="transparency-edge">100%</span>
            <el-slider
              :model-value="zoomDraft"
              :min="100"
              :max="150"
              :step="5"
              :show-tooltip="false"
              aria-label="界面缩放"
              @update:model-value="onZoomInput"
              @change="onZoomChange"
            />
            <span class="transparency-edge">150%</span>
          </div>
          <p class="field-hint">拖动停止后才会应用缩放，调整整个界面的显示比例。</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.reset-btn {
  flex-shrink: 0;
}

.appearance-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.appearance-card {
  padding: var(--space-4);
}

.card-head-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.appearance-card .section-head {
  flex-wrap: wrap;
}

.card-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  background: var(--accent-weak);
  color: var(--accent);
  font-size: var(--fs-meta);
  font-weight: 500;
  white-space: nowrap;
}

.card-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.card-body .field {
  margin-bottom: 0;
}

.card-body .field-hint {
  margin: 0;
  max-width: none;
}

.mode-option {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.hue-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: var(--space-2);
}

.backdrop-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.backdrop-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3);
}

.backdrop-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-regular);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.backdrop-card-label {
  font-weight: 500;
  line-height: 1.3;
}

.backdrop-card.active .backdrop-card-label {
  color: var(--accent);
  font-weight: 600;
}

.backdrop-preview {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 2px solid transparent;
  border-radius: 10px;
  background:
    radial-gradient(circle at 18% 24%, #ffb36b 0 30%, transparent 56%),
    radial-gradient(circle at 82% 18%, #6fd0bf 0 28%, transparent 60%),
    radial-gradient(circle at 76% 86%, #e7a0c5 0 30%, transparent 58%),
    linear-gradient(135deg, #f6cf80 0%, #8fceb7 48%, #d68cb7 100%);
  box-shadow: var(--shadow-1);
  transition:
    border-color 0.16s var(--ease),
    box-shadow 0.16s var(--ease),
    transform 0.16s var(--ease);
}

.backdrop-card:hover .backdrop-preview {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  transform: translateY(-1px);
}

.backdrop-card.active .backdrop-preview {
  border-color: var(--accent);
  box-shadow:
    0 0 0 1px var(--accent),
    var(--ring),
    var(--shadow-1);
}

.backdrop-check {
  position: absolute;
  top: 6px;
  right: 6px;
  color: var(--accent);
  border-radius: var(--radius-pill);
  background: var(--surface);
  font-size: 16px;
}

/* 缩略图里的迷你窗口：用半透明/模糊/纯色区分四种材质 */
.bp-window {
  position: absolute;
  inset: 10% 8% 8%;
  display: flex;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, #fff 55%, transparent);
  border-radius: 5px;
  box-shadow: 0 5px 12px rgba(0, 0, 0, 0.18);
}

.bp-side {
  flex: none;
  width: 24%;
  border-right: 1px solid color-mix(in srgb, var(--text) 8%, transparent);
}

.bp-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 6px;
}

.bp-bar {
  display: block;
  width: 42%;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 34%, transparent);
}

.bp-card {
  display: block;
  flex: 1;
  border-radius: 3px;
}

.bp-card--short {
  flex: 0.55;
}

[data-mode='off'] .bp-window {
  background: var(--el-bg-color);
}

[data-mode='off'] .bp-side {
  background: color-mix(in srgb, var(--text) 7%, var(--el-bg-color));
}

[data-mode='off'] .bp-card {
  background: color-mix(in srgb, var(--text) 7%, var(--el-bg-color));
}

[data-mode='acrylic'] .bp-window {
  background: color-mix(in srgb, var(--el-bg-color) 26%, transparent);
  backdrop-filter: blur(9px) saturate(1.35);
  -webkit-backdrop-filter: blur(9px) saturate(1.35);
}

[data-mode='acrylic'] .bp-side,
[data-mode='acrylic'] .bp-card {
  background: color-mix(in srgb, var(--el-bg-color) 34%, transparent);
}

[data-mode='mica'] .bp-window {
  background: color-mix(in srgb, var(--el-bg-color) 64%, transparent);
  backdrop-filter: blur(2.5px) saturate(1.05);
  -webkit-backdrop-filter: blur(2.5px) saturate(1.05);
}

[data-mode='mica'] .bp-side,
[data-mode='mica'] .bp-card {
  background: color-mix(in srgb, var(--el-bg-color) 52%, transparent);
}

[data-mode='mica-art'] .bp-window {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-bg-color) 18%, transparent),
    color-mix(in srgb, var(--el-bg-color) 42%, transparent)
  );
  backdrop-filter: blur(1px) saturate(1.5);
  -webkit-backdrop-filter: blur(1px) saturate(1.5);
}

[data-mode='mica-art'] .bp-side,
[data-mode='mica-art'] .bp-card {
  background: color-mix(in srgb, var(--el-bg-color) 28%, transparent);
}

.option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.option-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.option-row-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}

.option-row-desc {
  font-size: var(--fs-meta);
  line-height: 1.5;
  color: var(--text-muted);
}

.slider-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.transparency-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.transparency-value {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-pill);
  background: var(--accent-weak);
  color: var(--accent);
  font-size: var(--fs-meta);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.transparency-control {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.transparency-control .el-slider {
  flex: 1;
  min-width: 0;
}

.transparency-edge {
  flex: none;
  color: var(--text-muted);
  font-size: 11.5px;
}

/* —— 背景图片 —— */
.bg-current {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.bg-preview {
  width: 100%;
  aspect-ratio: 16 / 5;
  max-height: 150px;
  border: 1px solid var(--border-lighter);
  border-radius: var(--radius-md);
  background-color: var(--surface-2);
  background-position: center;
  background-size: cover;
  box-shadow: var(--shadow-1);
}

.bg-current-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
}

.bg-current-hint {
  font-size: var(--fs-meta);
  line-height: 1.5;
  color: var(--text-muted);
}

.bg-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.bg-dropzone {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-4);
  border: 1px dashed var(--edge);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-regular);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s var(--ease),
    background-color 0.16s var(--ease),
    box-shadow 0.16s var(--ease);
}

.bg-dropzone:hover {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 4%, transparent);
}

.bg-dropzone:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: var(--ring);
}

.bg-dropzone-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--accent-weak);
  color: var(--accent);
}

.bg-dropzone-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.bg-dropzone-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.bg-dropzone-desc {
  font-size: var(--fs-meta);
  line-height: 1.5;
  color: var(--text-muted);
}

.bg-dropzone-action {
  flex: none;
  color: var(--text-muted);
}

.bg-file-input {
  display: none;
}

@media (max-width: 720px) {
  .backdrop-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .option-row {
    align-items: flex-start;
  }
}

.hue-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2);
  border: 1px solid var(--border-lighter);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-regular);
  text-align: left;
  cursor: pointer;
  transition: var(--transition-color);
}

.hue-card:hover {
  border-color: var(--accent-hover);
  box-shadow: var(--shadow-1);
}

/* 玻璃模式下配色卡片同样透出背景，避免在透明卡片里出现实心白块 */
html.glass-on .hue-card {
  background: var(--glass-control-bg);
  backdrop-filter: blur(10px) saturate(1.05);
  -webkit-backdrop-filter: blur(10px) saturate(1.05);
}

/* 选中态不再用 2px 描边（会挤动内容，且深色主题下像一条黑框）：
   改 1px 主色描边 + 与全局焦点语言同款的 --ring */
.hue-card.active {
  border-color: var(--accent);
  box-shadow:
    0 0 0 1px var(--accent),
    var(--ring),
    var(--shadow-1);
  color: var(--text);
}

.hue-colors {
  display: flex;
  height: 18px;
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.hue-color {
  flex: 1;
}

.hue-label {
  font-size: 12px;
}

.hue-check {
  position: absolute;
  top: var(--space-1);
  right: var(--space-1);
  color: var(--accent);
  background: var(--surface);
  border-radius: var(--radius-pill);
  font-size: 14px;
}

html.glass-on .hue-check,
html.glass-on .backdrop-check {
  background: color-mix(in srgb, var(--el-bg-color) 62%, transparent);
}
</style>
