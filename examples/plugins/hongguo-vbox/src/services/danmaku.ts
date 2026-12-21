// SPDX-License-Identifier: GPL-3.0-only
// Danmaku window loading and sending via the signed App comment endpoints.
import { danmakuRequest, publishActionRequest } from '../api/endpoints'
import { parseDanmakuPage } from '../api/normalize'
import type { DanmakuPage, PublishInput } from '../api/types'
import type { HttpFn } from '../protocol/types'
import { assertActionAccepted } from './app-response'
import { signedAppJson } from './app-request'

const REQUEST_LABEL = '弹幕接口'

export async function loadDanmakuWindow(
  http: HttpFn,
  seriesId: string,
  episodeId: string,
  durationMs: number,
  startMs = 0,
  cursor = '',
  now = Date.now(),
): Promise<DanmakuPage> {
  const root = await signedAppJson(
    http,
    danmakuRequest(seriesId, episodeId, durationMs, startMs, cursor),
    now,
    REQUEST_LABEL,
  )
  return parseDanmakuPage(root, startMs)
}

export async function sendDanmaku(
  http: HttpFn,
  input: PublishInput,
  now = Date.now(),
): Promise<void> {
  const root = await signedAppJson(http, publishActionRequest({ ...input, kind: 'danmaku' }), now, REQUEST_LABEL)
  assertActionAccepted(root, '发送弹幕')
}
