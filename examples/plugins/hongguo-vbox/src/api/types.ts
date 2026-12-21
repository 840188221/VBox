// SPDX-License-Identifier: GPL-3.0-only
// Normalized API models shared by the Hongguo app plugin pages and tests.
// These types are intentionally independent from raw upstream JSON field names.

export type FeedTab = '16' | '39' | '36'

export type ApiMethod = 'GET' | 'POST'

/** A declarative request description consumed by vbox.net.request. */
export interface ApiRequestSpec {
  method: ApiMethod
  url: string
  headers?: Record<string, string>
  /** JSON string body for POST requests. */
  body?: string
}

export interface SeriesSummary {
  id: string
  title: string
  cover: string
  description: string
  episodeCount: number
  badge: string
  tags: string[]
}

export interface FeedCard extends SeriesSummary {
  firstEpisodeVid: string
  recommendInfo: string
  contentType: number
  showType: number
  groupId: string
  filterInfo: string
}

export interface FeedFlow {
  cellId: string
  planId: string
  versionTag: string
}

export interface FeedCursor {
  sessionId: string
  offset: number
  flow: FeedFlow | null
  filterIds: string[]
  recentImprGids: string[]
  sessionUuid: string
  unsigned: boolean
}

export interface FeedPage {
  items: FeedCard[]
  sessionId: string
  served: number
  flow: FeedFlow | null
  filterIds: string[]
  hasMore: boolean
  nextOffset: number | null
}

export interface SearchItem extends SeriesSummary {
  score: string
  playCount: number
  hot: string
  copyright: string
  vid: string
  duration: number
  horizCover: string
}

export interface SearchCursor {
  offset: number
  passback: string
  searchId: string
}

export interface SearchPage {
  items: SearchItem[]
  nextOffset: number
  passback: string
  searchId: string
  hasMore: boolean
}

export interface Episode {
  vid: string
  /** 1-based episode index reported by the server. */
  index: number
  title: string
  duration: number
  cover: string
  commentCount: number
  diggCount: number
}

export interface Celebrity {
  name: string
  role: string
  avatar: string
  intro: string
}

export interface VideoDetail {
  series: SeriesSummary
  status: string
  playCount: number
  followedCount: number
  createTime: number
  copyright: string
  episodes: Episode[]
  celebrities: Celebrity[]
  categories: string[]
}

export interface WebsiteProfile {
  nickname: string
  avatarUrl: string
}

export interface UserProfile {
  id: string
  nickname: string
  avatarUrl: string
}

export interface UserStats {
  follows: number | null
  fans: number | null
  likes: number | null
  signature: string
}

export interface HistoryEntry {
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

export interface FavoriteItem extends SeriesSummary {
  collectedAt: number
}

export interface LikeItem extends SeriesSummary {
  likedAt: number
}

export interface LikePage {
  items: LikeItem[]
  hasMore: boolean
  nextOffset: number
}

export interface CommentItem {
  id: string
  author: string
  avatarUrl: string
  text: string
  createdAt: number | null
  likes: number
}

export interface CommentPage {
  comments: CommentItem[]
  nextCursor: string | null
}

export interface DanmakuItem {
  id: string
  offsetMs: number
  text: string
  diggCount: number
}

export interface DanmakuPage {
  items: DanmakuItem[]
  nextStartMs: number
  cursor: string
  hasMore: boolean
}

export interface SeriesLikeInput {
  seriesId: string
  videoId?: string
  liked: boolean
}

export interface PublishReplyTarget {
  commentId?: string
  replyId?: string
  userId?: string
}

export interface PublishInput {
  kind: 'comments' | 'danmaku' | 'replies' | 'danmaku-replies'
  seriesId: string
  videoId: string
  text: string
  offsetMs?: number
  durationMs?: number
  replyTarget?: PublishReplyTarget
}

export interface CommentLikeInput {
  kind?: 'comments' | 'danmaku'
  commentId: string
  videoId?: string
  liked: boolean
}

export interface CommentDeleteInput {
  kind?: 'comments' | 'replies' | 'danmaku'
  commentId: string
}

export interface FollowUserInput {
  userId: string
  following: boolean
}

export interface ProgressUploadEntry {
  seriesId: string
  episodeId: string
  /** 0-based episode index; uploaded as `vid_index + 1`. */
  episodeIndex: number
  episodeCount: number
  positionMs: number
  durationMs: number
  updatedAtMs: number
}
