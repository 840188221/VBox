// SPDX-License-Identifier: GPL-3.0-only
// Persistent history/preferences helpers. Only non-sensitive metadata is kept:
// never persist playback URLs, encryption keys, cookies or device identifiers.
import type { PlaybackOption } from './protocol/types'

export interface HistoryItem {
  vid: string
  contentType: string
  codecMode: 'default' | 'auto' | 'software'
  at: number
  count: number
  summary: string
}

export interface StoredPrefs {
  codecMode: 'default' | 'auto' | 'software'
  contentType: string
}

export interface StoredState {
  version: 1
  history: HistoryItem[]
  prefs: StoredPrefs
}

export const STORAGE_KEY = 'hongguo.state.v1'
export const MAX_HISTORY = 30
export const DEFAULT_PREFS: StoredPrefs = { codecMode: 'default', contentType: '1004' }

const MODES: Array<StoredPrefs['codecMode']> = ['default', 'auto', 'software']

export function isCodecMode(value: unknown): value is StoredPrefs['codecMode'] {
  return typeof value === 'string' && (MODES as string[]).includes(value)
}

export function emptyState(): StoredState {
  return { version: 1, history: [], prefs: { ...DEFAULT_PREFS } }
}

function sanitizeHistoryItem(raw: unknown): HistoryItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const vid = typeof item.vid === 'string' && /^[0-9]{1,32}$/.test(item.vid) ? item.vid : ''
  if (!vid) return null
  const contentType =
    typeof item.contentType === 'string' && /^[0-9]{1,16}$/.test(item.contentType)
      ? item.contentType
      : DEFAULT_PREFS.contentType
  const codecMode = isCodecMode(item.codecMode) ? item.codecMode : DEFAULT_PREFS.codecMode
  const at =
    typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0 ? Math.floor(item.at) : 0
  const count =
    typeof item.count === 'number' && Number.isFinite(item.count)
      ? Math.max(0, Math.min(999, Math.floor(item.count)))
      : 0
  const summary =
    typeof item.summary === 'string'
      ? item.summary.replace(/[\u0000-\u001f]/g, ' ').slice(0, 80)
      : ''
  return { vid, contentType, codecMode, at, count, summary }
}

export function parseStoredState(raw: unknown): StoredState {
  const state = emptyState()
  if (!raw || typeof raw !== 'object') return state
  const data = raw as Record<string, unknown>
  if (data.version !== 1) return state
  if (Array.isArray(data.history)) {
    const seen = new Set<string>()
    for (const entry of data.history) {
      if (state.history.length >= MAX_HISTORY) break
      const item = sanitizeHistoryItem(entry)
      if (!item || seen.has(item.vid)) continue
      seen.add(item.vid)
      state.history.push(item)
    }
  }
  if (data.prefs && typeof data.prefs === 'object') {
    const prefs = data.prefs as Record<string, unknown>
    if (isCodecMode(prefs.codecMode)) state.prefs.codecMode = prefs.codecMode
    if (typeof prefs.contentType === 'string' && /^[0-9]{1,16}$/.test(prefs.contentType)) {
      state.prefs.contentType = prefs.contentType
    }
  }
  return state
}

export function summarizeOptions(options: PlaybackOption[]): string {
  const qualities: string[] = []
  for (const option of options) {
    const label = option.Quality || (option.Height > 0 ? `${option.Height}P` : '')
    if (label && !qualities.includes(label)) qualities.push(label)
  }
  if (qualities.length) return qualities.slice(0, 6).join(' / ')
  return options.length ? `${options.length} 个清晰度` : ''
}

export function upsertHistory(list: HistoryItem[], item: HistoryItem): HistoryItem[] {
  const rest = list.filter((entry) => entry.vid !== item.vid)
  return [item, ...rest].slice(0, MAX_HISTORY)
}

export function removeHistory(list: HistoryItem[], vid: string): HistoryItem[] {
  return list.filter((entry) => entry.vid !== vid)
}
