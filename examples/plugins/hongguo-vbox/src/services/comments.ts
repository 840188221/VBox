// SPDX-License-Identifier: GPL-3.0-only
// Episode comments: signed list/pagination, publishing, like and delete actions.
import {
  commentActionRequest,
  commentDeleteRequest,
  commentListRequest,
  publishActionRequest,
} from '../api/endpoints'
import { parseCommentsPage, parsePostedComment } from '../api/normalize'
import type {
  CommentDeleteInput,
  CommentItem,
  CommentLikeInput,
  CommentPage,
  PublishInput,
} from '../api/types'
import type { HttpFn } from '../protocol/types'
import { isAuthExpiredError } from './account'
import { assertActionAccepted, serviceError } from './app-response'
import { signedAppJson } from './app-request'

const REQUEST_LABEL = '评论接口'

export async function loadComments(
  http: HttpFn,
  seriesId: string,
  episodeId: string,
  cursor = '',
  now = Date.now(),
): Promise<CommentPage> {
  const root = await signedAppJson(
    http,
    commentListRequest(seriesId, episodeId, cursor || undefined),
    now,
    REQUEST_LABEL,
  )
  return parseCommentsPage(root, seriesId, episodeId, cursor || undefined)
}

export async function publishComment(
  http: HttpFn,
  input: PublishInput,
  now = Date.now(),
): Promise<CommentItem | null> {
  const root = await signedAppJson(http, publishActionRequest(input), now, REQUEST_LABEL)
  if (input.kind === 'comments' || input.kind === 'replies') {
    try {
      return parsePostedComment(root, input.seriesId, input.videoId)
    } catch (failure) {
      if (isAuthExpiredError(failure)) throw failure
      return null
    }
  }
  assertActionAccepted(root, input.kind === 'danmaku' ? '发送弹幕' : '发送回复')
  return null
}

export async function likeComment(
  http: HttpFn,
  input: CommentLikeInput,
  now = Date.now(),
): Promise<void> {
  const root = await signedAppJson(http, commentActionRequest(input), now, REQUEST_LABEL)
  assertActionAccepted(root, input.liked ? '点赞' : '取消点赞')
}

export async function deleteComment(
  http: HttpFn,
  input: CommentDeleteInput,
  now = Date.now(),
): Promise<void> {
  if (input.kind === 'danmaku') {
    throw serviceError('当前仅支持删除评论', { code: 'INVALID_ARGUMENT' })
  }
  const root = await signedAppJson(http, commentDeleteRequest({ ...input, kind: input.kind || 'comments' }), now, REQUEST_LABEL)
  assertActionAccepted(root, '删除评论')
}
