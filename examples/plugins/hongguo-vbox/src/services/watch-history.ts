// SPDX-License-Identifier: GPL-3.0-only
// Local watch-node persistence and cloud history resume lookup for the
// immersive player. Local storage only keeps playback metadata (episode id,
// index and position); it never stores playback URLs, decryption keys or cookies.
import type { VideoDetail } from '../api/types'
import type { HttpFn } from '../protocol/types'
import { loadRemoteHistory, uploadProgress } from './history-sync'
import { getVbox } from '../vbox-client'

export const WATCH_STORAGE_KEY = 'hongguo.watch.v1'
const MAX_RECORDS = 200

export interface WatchRecord {
  seriesId: string
  seriesTitle: string
  cover: string
  episodeId: string
  /** 0-based episode index. */
  episodeIndex: number
  episodeCount: number
  positionMs: number
  durationMs: number
  updatedAt: number
}

export interface ResumePoint {
  episodeVid: string
  episodeIndex: number
  positionSec: number
}

let cache: Record<string, WatchRecord> | null = null
let cachePromise: Promise<Record<string, WatchRecord>> | null = null
let remoteCache: { at: number; entries: Awaited<ReturnType<typeof loadRemoteHistory>> } | null = null
let remotePromise: Promise<Awaited<ReturnType<typeof loadRemoteHistory>> | null> | null = null

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

export function normalizeWatchRecord(raw: unknown): WatchRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const seriesId = typeof item.seriesId === 'string' ? item.seriesId.trim() : ''
  if (!/^[1-9][0-9]{0,29}$/.test(seriesId)) return null
  const episodeIndex = Math.max(0, Math.floor(num(item.episodeIndex)))
  return {
    seriesId,
    seriesTitle: typeof item.seriesTitle === 'string' ? item.seriesTitle.slice(0, 200) : '',
    cover: typeof item.cover === 'string' ? item.cover.slice(0, 2048) : '',
    episodeId: typeof item.episodeId === 'string' && /^\d{1,32}$/.test(item.episodeId) ? item.episodeId : '',
    episodeIndex,
    episodeCount: Math.max(0, Math.floor(num(item.episodeCount))),
    positionMs: Math.max(0, Math.floor(num(item.positionMs))),
    durationMs: Math.max(0, Math.floor(num(item.durationMs))),
    updatedAt: Math.max(0, Math.floor(num(item.updatedAt))),
  }
}

function normalizeMap(raw: unknown): Record<string, WatchRecord> {
  const out: Record<string, WatchRecord> = {}
  if (!raw || typeof raw !== 'object') return out
  const data = raw as Record<string, unknown>
  if (data.version !== 1 || !data.records || typeof data.records !== 'object') return out
  for (const entry of Object.values(data.records as Record<string, unknown>)) {
    const record = normalizeWatchRecord(entry)
    if (record) out[record.seriesId] = record
  }
  return out
}

async function readMap(): Promise<Record<string, WatchRecord>> {
  if (cache) return cache
  if (!cachePromise) {
    cachePromise = (async () => {
      const host = getVbox()
      if (!host || typeof host.storage?.get !== 'function') return {}
      try {
        const raw = await host.storage.get<unknown>(WATCH_STORAGE_KEY)
        return normalizeMap(raw)
      } catch {
        return {}
      }
    })()
      .then((map) => {
        cache = map
        cachePromise = null
        return map
      })
      .catch(() => {
        cachePromise = null
        return {}
      })
  }
  return cachePromise
}

/** Reset in-memory caches (tests / account switches). */
export function resetWatchCaches(): void {
  cache = null
  cachePromise = null
  remoteCache = null
  remotePromise = null
}

export async function getLocalWatchRecord(seriesId: string): Promise<WatchRecord | null> {
  const map = await readMap()
  return map[seriesId] || null
}

/** 最近一次观看节点（用于推荐队列丢失时仍从上次短剧续播） */
export async function getLatestWatchRecord(): Promise<WatchRecord | null> {
  const map = await readMap()
  let latest: WatchRecord | null = null
  for (const record of Object.values(map)) {
    if (!latest || record.updatedAt > latest.updatedAt) latest = record
  }
  return latest
}

export async function saveWatchRecord(record: WatchRecord): Promise<void> {
  const normalized = normalizeWatchRecord(record)
  if (!normalized) return
  const map = await readMap()
  map[normalized.seriesId] = normalized
  const keys = Object.keys(map)
  if (keys.length > MAX_RECORDS) {
    keys
      .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
      .slice(0, keys.length - MAX_RECORDS)
      .forEach((key) => delete map[key])
  }
  const host = getVbox()
  if (!host || typeof host.storage?.set !== 'function') return
  try {
    await host.storage.set(WATCH_STORAGE_KEY, {
      version: 1,
      records: Object.fromEntries(Object.entries(map).map(([key, value]) => [key, { ...value }])),
    })
  } catch {
    // Storage quota/permission failures must not break playback.
  }
}

async function loadRemoteCached(http: HttpFn): Promise<Awaited<ReturnType<typeof loadRemoteHistory>> | null> {
  const now = Date.now()
  if (remoteCache && now - remoteCache.at < 60_000) return remoteCache.entries
  if (!remotePromise) {
    remotePromise = loadRemoteHistory(http, now)
      .then((entries) => {
        remoteCache = { at: Date.now(), entries }
        return entries
      })
      .catch(() => null)
      .finally(() => {
        remotePromise = null
      })
  }
  const pending = remotePromise
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3000)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Resolve the resume node for a series: local watch record first, then cloud
 * watch history when the host reports a signed-in account.
 */
export async function resolveResumePoint(
  http: HttpFn | null,
  seriesId: string,
  loggedIn: boolean,
): Promise<ResumePoint | null> {
  const local = await getLocalWatchRecord(seriesId)
  if (local && (local.episodeId || local.episodeIndex >= 0)) {
    return {
      episodeVid: local.episodeId,
      episodeIndex: local.episodeIndex,
      positionSec: Math.max(0, Math.floor(local.positionMs / 1000)),
    }
  }
  if (!loggedIn || !http) return null
  const entries = await loadRemoteCached(http)
  const hit = entries?.find((entry) => entry.seriesId === seriesId && entry.episodeId)
  if (!hit) return null
  return {
    episodeVid: hit.episodeId,
    episodeIndex: Math.max(0, Math.floor(hit.episodeIndex)),
    positionSec: Math.max(0, Math.floor(hit.positionMs / 1000)),
  }
}

/** Persist locally and optionally upload the signed-in cloud progress entry. */
export function persistWatchRecord(
  http: HttpFn | null,
  detail: VideoDetail,
  episodeIndex: number,
  episodeId: string,
  timeSec: number,
  durationSec: number,
  loggedIn: boolean,
): void {
  const time = Math.max(0, Number(timeSec) || 0)
  const duration = Math.max(0, Number(durationSec) || 0)
  if (!detail?.series?.id || !episodeId || time <= 0) return
  const episode = detail.episodes[episodeIndex]
  const serverIndex = episode && episode.index > 0 ? episode.index - 1 : Math.max(0, episodeIndex)
  const record: WatchRecord = {
    seriesId: detail.series.id,
    seriesTitle: detail.series.title,
    cover: detail.series.cover,
    episodeId,
    episodeIndex: Math.max(0, episodeIndex),
    episodeCount: detail.series.episodeCount || detail.episodes.length,
    positionMs: Math.floor(time * 1000),
    durationMs: Math.floor(Math.max(duration, 0) * 1000),
    updatedAt: Date.now(),
  }
  void saveWatchRecord(record)
  if (loggedIn && http && record.durationMs > 0) {
    void uploadProgress(
      http,
      {
        seriesId: record.seriesId,
        episodeId,
        episodeIndex: serverIndex,
        episodeCount: record.episodeCount,
        positionMs: record.positionMs,
        durationMs: record.durationMs,
        updatedAtMs: record.updatedAt,
      },
      record.updatedAt,
    ).catch(() => undefined)
  }
}

/** Pick the episode matching a resume point (exact vid, then 0-based index). */
export function pickResumeEpisode(
  detail: VideoDetail,
  point: ResumePoint | null,
): { index: number; startSec: number } {
  if (!point || !detail.episodes.length) return { index: 0, startSec: 0 }
  const exact = point.episodeVid
    ? detail.episodes.findIndex((episode) => episode.vid === point.episodeVid)
    : -1
  const index =
    exact >= 0
      ? exact
      : Math.max(0, Math.min(detail.episodes.length - 1, point.episodeIndex))
  return { index, startSec: Math.max(0, point.positionSec || 0) }
}
