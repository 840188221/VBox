// SPDX-License-Identifier: GPL-3.0-only
// Cloud watch-history loading and progress upload (signed App API; login cookies
// come from the host cookie container via the manifest cookieBridge).
import {
  historyProgressRequest,
  historyRecordsRequest,
  multiDetailRequest,
  progressUploadRequest,
} from '../api/endpoints'
import {
  enrichHistory,
  parseHistoryProgress,
  parseHistoryRecords,
  parseMultiDetailRows,
} from '../api/normalize'
import type { HistoryEntry, ProgressUploadEntry } from '../api/types'
import type { HttpFn } from '../protocol/types'
import { signedAppSpec, terminalHostFailure } from './app-request'

async function enrichEntries(http: HttpFn, entries: HistoryEntry[], now: number): Promise<HistoryEntry[]> {
  if (!entries.length) return entries
  const needsEnrichment = entries.some(
    (entry) =>
      entry.seriesTitle.startsWith('剧集 ') || !entry.cover || entry.episodeCount === 0,
  )
  if (!needsEnrichment) return entries
  try {
    const ids = Array.from(new Set(entries.map((entry) => entry.seriesId))).slice(0, 50)
    const root = await signedAppSpec(http, multiDetailRequest(ids), now, '观看记录接口')
    return enrichHistory(entries, parseMultiDetailRows(root))
  } catch (error) {
    if (terminalHostFailure(error)) throw error
    return entries
  }
}

/** Load cloud watch history: progress list first, falling back to full records. */
export async function loadRemoteHistory(
  http: HttpFn,
  now = Date.now(),
): Promise<HistoryEntry[]> {
  let entries: HistoryEntry[] = []
  try {
    const root = await signedAppSpec(http, historyProgressRequest(), now, '观看记录接口')
    entries = parseHistoryProgress(root)
  } catch (error) {
    if (terminalHostFailure(error)) throw error
    entries = []
  }
  if (!entries.length) {
    const root = await signedAppSpec(http, historyRecordsRequest(), now, '观看记录接口')
    entries = parseHistoryRecords(root)
  }
  return enrichEntries(http, entries, now)
}

/** Upload one watched episode progress entry for the logged-in account. */
export async function uploadProgress(
  http: HttpFn,
  entry: ProgressUploadEntry,
  now = Date.now(),
): Promise<void> {
  await signedAppSpec(http, progressUploadRequest(entry), now, '观看进度同步')
}
