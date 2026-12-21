// SPDX-License-Identifier: GPL-3.0-only
// Series detail orchestration: signed App multi_video_detail request with
// unsigned fallback and normalized episode metadata.
import { APP_HOST_A, PATHS, videoDetailBody } from '../api/endpoints'
import { parseVideoDetail } from '../api/normalize'
import type { VideoDetail } from '../api/types'
import { Buffer } from '../protocol/crypto'
import { RECOMMEND_UNSIGNED_UA, signAppRequest } from '../protocol/recommend-sign'
import type { HttpFn } from '../protocol/types'
import { decodeAppRoot, serviceError, type ServiceError } from './app-response'
import { getRecommendIdentity } from './recommend'

export interface DetailLoadResult {
  detail: VideoDetail
  unsigned: boolean
}

function terminalHostFailure(error: unknown): boolean {
  const code = (error as Partial<ServiceError> | null)?.code
  return code === 'E_PERMISSION_DENIED' || code === 'E_NOT_ALLOWED'
}

async function loadOnce(
  http: HttpFn,
  seriesId: string,
  identity: Awaited<ReturnType<typeof getRecommendIdentity>> | null,
  now: number,
): Promise<VideoDetail> {
  const bodyText = JSON.stringify(videoDetailBody(seriesId))
  const bodyBytes = Buffer.from(bodyText)
  const url = `${APP_HOST_A}${PATHS.videoDetail}`
  let result
  if (identity) {
    const signed = signAppRequest(url, identity, {}, bodyText, now)
    result = await http('POST', signed.url, signed.headers, bodyBytes, 12_000)
  } else {
    result = await http(
      'POST',
      url,
      {
        'User-Agent': RECOMMEND_UNSIGNED_UA,
        Accept: 'application/json; charset=utf-8',
        'Content-Type': 'application/json; charset=utf-8',
      },
      bodyBytes,
      12_000,
    )
  }
  const root = decodeAppRoot(result, '剧集详情接口')
  const detail = parseVideoDetail(root, seriesId)
  if (!detail.episodes.length) {
    throw serviceError('剧集详情未返回可用分集', { code: 'DETAIL_EMPTY_EPISODES' })
  }
  return detail
}

/** Load series metadata and episodes by series id. */
export async function loadVideoDetail(
  http: HttpFn,
  seriesId: string,
  now = Date.now(),
): Promise<DetailLoadResult> {
  const id = String(seriesId ?? '').trim()
  if (!/^[1-9][0-9]{0,29}$/.test(id)) {
    throw serviceError('剧集编号无效', { code: 'INVALID_SERIES_ID' })
  }
  let identity: Awaited<ReturnType<typeof getRecommendIdentity>> | null = null
  try {
    identity = await getRecommendIdentity(http)
  } catch {
    identity = null
  }
  if (identity) {
    try {
      const detail = await loadOnce(http, id, identity, now)
      return { detail, unsigned: false }
    } catch (error) {
      if (terminalHostFailure(error)) throw error
    }
  }
  const detail = await loadOnce(http, id, null, now)
  return { detail, unsigned: true }
}
