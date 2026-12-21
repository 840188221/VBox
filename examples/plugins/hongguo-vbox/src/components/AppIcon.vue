<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Icon facade backed by the same @solar-icons/vue set used by VBox.
import { computed } from 'vue'
import { ArrowLeftIcon } from '@solar-icons/vue/linear/arrow-left'
import { ArrowRightIcon } from '@solar-icons/vue/linear/arrow-right'
import { BookmarkIcon } from '@solar-icons/vue/linear/bookmark'
import { ChatRoundLineIcon } from '@solar-icons/vue/linear/chat-round-line'
import { ChatDotsIcon } from '@solar-icons/vue/linear/chat-dots'
import { CheckCircleIcon } from '@solar-icons/vue/linear/check-circle'
import { ClapperboardIcon } from '@solar-icons/vue/linear/clapperboard'
import { CloseIcon } from '@solar-icons/vue/linear/close'
import { CopyIcon } from '@solar-icons/vue/linear/copy'
import { DangerTriangleIcon } from '@solar-icons/vue/linear/danger-triangle'
import { HeartIcon } from '@solar-icons/vue/linear/heart'
import { HighQualityIcon } from '@solar-icons/vue/linear/high-quality'
import { HistoryIcon } from '@solar-icons/vue/linear/history'
import { HomeIcon } from '@solar-icons/vue/linear/home'
import { InfoCircleIcon } from '@solar-icons/vue/linear/info-circle'
import { LoaderIcon } from '@solar-icons/vue/linear/loader'
import { MagicWandIcon } from '@solar-icons/vue/linear/magic-wand'
import { MagnifierIcon } from '@solar-icons/vue/linear/magnifier'
import { MenuDotsIcon } from '@solar-icons/vue/linear/menu-dots'
import { PauseIcon } from '@solar-icons/vue/linear/pause'
import { PlayIcon } from '@solar-icons/vue/linear/play'
import { PlaylistIcon } from '@solar-icons/vue/linear/playlist'
import { RefreshIcon } from '@solar-icons/vue/linear/refresh'
import { RepeatIcon } from '@solar-icons/vue/linear/repeat'
import { SkipNextIcon } from '@solar-icons/vue/linear/skip-next'
import { SkipPreviousIcon } from '@solar-icons/vue/linear/skip-previous'
import { SparklesIcon } from '@solar-icons/vue/linear/sparkles'
import { TuningIcon } from '@solar-icons/vue/linear/tuning'
import { UserIcon } from '@solar-icons/vue/linear/user'
import { VideocameraIcon } from '@solar-icons/vue/linear/videocamera'
import { VolumeCrossIcon } from '@solar-icons/vue/linear/volume-cross'
import { VolumeLoudIcon } from '@solar-icons/vue/linear/volume-loud'

const props = withDefaults(
  defineProps<{
    name: string
    size?: number | string
    strokeWidth?: number
    filled?: boolean
  }>(),
  { size: 20, strokeWidth: 1.5, filled: false },
)

const ICONS = {
  home: HomeIcon,
  search: MagnifierIcon,
  wand: MagicWandIcon,
  history: HistoryIcon,
  user: UserIcon,
  play: PlayIcon,
  pause: PauseIcon,
  heart: HeartIcon,
  bookmark: BookmarkIcon,
  copy: CopyIcon,
  refresh: RefreshIcon,
  clapperboard: ClapperboardIcon,
  film: VideocameraIcon,
  alert: DangerTriangleIcon,
  info: InfoCircleIcon,
  sparkles: SparklesIcon,
  arrowRight: ArrowRightIcon,
  arrowLeft: ArrowLeftIcon,
  check: CheckCircleIcon,
  close: CloseIcon,
  message: ChatRoundLineIcon,
  danmaku: ChatDotsIcon,
  more: MenuDotsIcon,
  volume: VolumeLoudIcon,
  mute: VolumeCrossIcon,
  filter: TuningIcon,
  skipBack: SkipPreviousIcon,
  skipForward: SkipNextIcon,
  list: PlaylistIcon,
  loader: LoaderIcon,
  quality: HighQualityIcon,
  repeat: RepeatIcon,
} as const

const icon = computed(() => ICONS[props.name as keyof typeof ICONS] ?? InfoCircleIcon)
</script>

<template>
  <component
    :is="icon"
    class="app-icon solar-icon"
    :size="size"
    :stroke-width="strokeWidth"
    :alt="filled ? '' : undefined"
  />
</template>
