// SPDX-License-Identifier: GPL-3.0-only
// Endpoint contracts for the Hongguo web/app APIs. All network traffic is
// executed by the host through `vbox.net.request`; this module only builds
// declarative request specs and never performs I/O itself.
import type {
  ApiRequestSpec,
  CommentDeleteInput,
  CommentLikeInput,
  FeedCursor,
  FeedTab,
  FollowUserInput,
  PublishInput,
  ProgressUploadEntry,
  SearchCursor,
  SeriesLikeInput,
} from './types'

export const APP_HOST_A = 'https://api5-normal-sinfonlinea.fqnovel.com'
export const APP_HOST_B = 'https://api5-normal-sinfonlineb.fqnovel.com'
export const APP_HOST_HL = 'https://api5-normal-hl.fqnovel.com'
export const READING_HOST = 'https://reading.snssdk.com'
export const WEB_HOST = 'https://hongguoduanju.com'
export const LOGIN_URL = `${WEB_HOST}/`
export const LOGIN_READY_COOKIE = 'sessionid'

export const PATHS = {
  feedEntry: '/reading/bookapi/bookmall/tab/v',
  feedCell: '/reading/bookapi/bookmall/cell/change/v',
  searchTab: '/reading/bookapi/search/tab/v',
  searchSuggest: '/reading/bookapi/search/suggest/v',
  searchCue: '/reading/bookapi/search/cue/v',
  videoDetail: '/novel/player/multi_video_detail/v1',
  userInfo: '/reading/user/info/v1/',
  userBasicInfo: '/reading/user/basic_info/get/v1/',
  websiteProfile: '/passport/account/info/v2/',
  readProgressList: '/reading/bookapi/read_progress/list/v1/',
  readProgressUpload: '/reading/bookapi/read_progress/upload/v1/',
  readHistoryList: '/reading/bookapi/read_history/list/v1/',
  multiDetail: '/reading/bookapi/multi-detail/v1/',
  favoriteList: '/reading/bookapi/bookshelf/video/list/v1/',
  favoriteInfo: '/reading/bookapi/bookshelf/video/info/v1/',
  favoriteUpdate: '/reading/bookapi/bookshelf/video/update/v',
  actionMget: '/reading/ugc/action/mget/v1/',
  seriesAction: '/novel/articleapi/do_action/v1/',
  commentList: (episodeId: string) => `/novel/commentapi/comment/list/${episodeId}/v1/`,
  commentAdd: '/novel/commentapi/comment/add/v1/',
  replyAdd: '/novel/commentapi/reply/add/v1/',
  commentAction: '/novel/commentapi/comment/do_action/v1/',
  commentDelete: '/novel/commentapi/comment/del/v1/',
} as const

export const MAX_COMMENT_LENGTH = 200
export const MAX_PUBLISH_COMMENT_LENGTH = 500
export const MAX_DANMAKU_LENGTH = 50
export const DANMAKU_WINDOW_MS = 30_000

const FEED_BASE_QUERY: Record<string, string> = {
  aid: '8662',
  app_name: 'novelread',
  channel: 'update_64',
  device_platform: 'android',
  os: 'android',
  ssmix: 'a',
  device_type: '25053RT47C',
  device_brand: 'Redmi',
  language: 'zh',
  os_api: '36',
  os_version: '16',
  resolution: '1280*2772',
  dpi: '520',
  ac: 'wifi',
  version_code: '73532',
  version_name: '7.3.5.32',
  manifest_version_code: '73532',
  update_version_code: '73532',
}

const COMMENT_LIST_BASE = {
  aid: 8662,
  comment_source: 4,
  server_channel: 18,
  group_type: 30,
}

function toQuery(values: Record<string, string | number | boolean | undefined | null>): string {
  return Object.keys(values)
    .filter((key) => values[key] !== undefined && values[key] !== null && values[key] !== '')
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(values[key]))}`)
    .join('&')
}

function joinUrl(base: string, path: string, query?: Record<string, string | number | boolean | undefined | null>): string {
  const suffix = query ? toQuery(query) : ''
  return `${base}${path}${suffix ? (path.includes('?') ? '&' : '?') + suffix : ''}`
}

export function cleanText(value: string, limit: number): string {
  return value.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, limit)
}

export function requireNumericId(value: unknown, label: string, minLength = 1, maxLength = 30): string {
  const text = String(value ?? '').trim()
  const pattern = new RegExp(`^[1-9][0-9]{${Math.max(0, minLength - 1)},${Math.max(0, maxLength - 1)}}$`)
  if (!pattern.test(text)) throw new Error(`${label}无效`)
  return text
}

function optionalNumericId(value: unknown): string {
  return String(value ?? '').trim()
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value)
}

/* ---------------- feed / recommend ---------------- */

export function feedEntryParams(
  tab: FeedTab,
  cursor: Partial<FeedCursor> = {},
  now = Date.now(),
): Record<string, string> {
  const offset = Math.max(0, Math.floor(Number(cursor.offset) || 0))
  const query: Record<string, string> = {
    ...FEED_BASE_QUERY,
    tab_type: tab,
    bottom_tab_type: '7',
    landing_bottom_tab_type: '7',
    client_template: '7',
    offset: String(offset),
    client_req_type: offset > 0 ? '2' : tab === '16' ? '1' : '4',
    _rticket: String(Math.floor(now)),
  }
  if (cursor.sessionId) query.session_id = cursor.sessionId
  if (cursor.sessionUuid) query.session_uuid = cursor.sessionUuid
  if (cursor.filterIds && cursor.filterIds.length) {
    query.filter_ids = cursor.filterIds.filter((id) => /^[1-9][0-9]{0,29}$/.test(id)).slice(0, 540).join(',')
  }
  if (cursor.recentImprGids && cursor.recentImprGids.length) {
    query.recent_impr_gid = cursor.recentImprGids.join(',')
  }
  return query
}

export function feedEntryRequest(
  tab: FeedTab,
  cursor: Partial<FeedCursor> = {},
  now = Date.now(),
): ApiRequestSpec {
  return { method: 'GET', url: joinUrl(APP_HOST_A, PATHS.feedEntry, feedEntryParams(tab, cursor, now)) }
}

export function feedCellParams(
  flow: { cellId: string; planId: string; versionTag: string },
  filterIds: string[] = [],
): Record<string, string> {
  const cellId = requireNumericId(flow.cellId, '续刷单元编号')
  const planId = requireNumericId(flow.planId, '书城计划编号')
  const versionTag = String(flow.versionTag ?? '').trim()
  if (!versionTag || versionTag.length > 4096) throw new Error('续刷版本标记无效')
  return {
    cell_id: cellId,
    plan_id: planId,
    version_tag: versionTag,
    client_template: '7',
    change_type: '0',
    client_req_type: '2',
    filter_ids: filterIds.filter((id) => /^[1-9][0-9]{0,29}$/.test(id)).slice(0, 540).join(','),
  }
}

export function feedCellRequest(
  flow: { cellId: string; planId: string; versionTag: string },
  filterIds: string[] = [],
): ApiRequestSpec {
  return {
    method: 'GET',
    url: joinUrl(APP_HOST_A, PATHS.feedCell, feedCellParams(flow, filterIds)),
  }
}

/* ---------------- search ---------------- */

export function searchRequest(query: string, cursor: Partial<SearchCursor> = {}): ApiRequestSpec {
  const keyword = query.trim()
  if (!keyword) throw new Error('搜索关键词不能为空')
  return {
    method: 'GET',
    url: joinUrl(READING_HOST, PATHS.searchTab, {
      query: keyword,
      tab_name: 'feed',
      search_source: '1',
      offset: String(Math.max(0, Math.floor(Number(cursor.offset) || 0))),
      count: '10',
      use_correct: 'true',
      passback: cursor.passback || '',
      search_id: cursor.searchId || '',
    }),
  }
}

export function searchSuggestRequest(query: string): ApiRequestSpec {
  const keyword = query.trim()
  if (!keyword) throw new Error('搜索关键词不能为空')
  return {
    method: 'GET',
    url: joinUrl(READING_HOST, PATHS.searchSuggest, { query: keyword }),
  }
}

export function searchCueRequest(query: string): ApiRequestSpec {
  const keyword = query.trim()
  if (!keyword) throw new Error('搜索关键词不能为空')
  return {
    method: 'GET',
    url: joinUrl(READING_HOST, PATHS.searchCue, { query: keyword }),
  }
}

/* ---------------- detail ---------------- */

const IMAGE_SHRINK =
  'W3siaW1hZ2VfdHlwZSI6MywiaW1hZ2Vfd2lkdGgiOjkwMCwic2hyaW5rX3R5cGUiOjN9LHsiaW1hZ2VfdHlwZSI6NCwiaW1hZ2Vfd2lkdGgiOjU0LCJzaHJpbmtfdHlwZSI6NH1d'

export function videoDetailBody(seriesId: string): Record<string, unknown> {
  return {
    biz_param: {
      detail_page_version: 0,
      disable_digg_stat: false,
      image_shrink_datas_str: IMAGE_SHRINK,
      need_all_video_definition: false,
      need_mp4_align: false,
      screen_width_px: '900',
      source: 7,
      use_os_player: false,
      use_server_dns: false,
    },
    dr_scene: 'preload',
    series_id: requireNumericId(seriesId, '剧集编号'),
  }
}

export function videoDetailRequest(seriesId: string): ApiRequestSpec {
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.videoDetail}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody(videoDetailBody(seriesId)),
  }
}

/* ---------------- account / profile ---------------- */

export function appProfileRequest(): ApiRequestSpec {
  return { method: 'GET', url: `${APP_HOST_A}${PATHS.userInfo}` }
}

export function appStatsRequest(): ApiRequestSpec {
  return { method: 'GET', url: `${APP_HOST_A}${PATHS.userBasicInfo}` }
}

export function websiteProfileRequest(): ApiRequestSpec {
  return {
    method: 'GET',
    url: joinUrl(WEB_HOST, PATHS.websiteProfile, {
      aid: '513755',
      passport_jssdk_version: '3.4.10',
      passport_jssdk_type: 'normal',
      account_sdk_source: 'web',
      is_from_ttaccount_sdk: '1',
      language: 'zh',
    }),
    headers: {
      Accept: 'application/json, text/javascript',
      Referer: `${WEB_HOST}/`,
      Origin: WEB_HOST,
    },
  }
}

/* ---------------- history ---------------- */

export function historyProgressRequest(limit = 50): ApiRequestSpec {
  return {
    method: 'GET',
    url: joinUrl(APP_HOST_A, PATHS.readProgressList, {
      book_types: '2',
      limit: String(Math.max(1, Math.min(100, Math.floor(limit)))),
    }),
  }
}

export function historyRecordsRequest(): ApiRequestSpec {
  return {
    method: 'GET',
    url: joinUrl(APP_HOST_A, PATHS.readHistoryList, {
      book_type: '2',
      limit: '0',
      offset: '0',
      last_min_read_timestamp_ms: '0',
      full_field: 'true',
      is_first_load: 'true',
      query_soft_deleted: 'false',
    }),
  }
}

export function progressUploadRequest(entry: ProgressUploadEntry): ApiRequestSpec {
  const seriesId = requireNumericId(entry.seriesId, '剧集编号')
  const episodeId = requireNumericId(entry.episodeId, '分集编号')
  const position = Math.max(0, Math.floor(entry.positionMs || 0))
  const duration = Math.max(0, Math.floor(entry.durationMs || 0))
  const rate = duration > 0 ? Math.min(1, Math.max(0, position / duration)).toFixed(4) : '0'
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.readProgressUpload}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody({
      books: [
        {
          book_id: seriesId,
          item_id: episodeId,
          vid_index: Math.max(1, Math.floor(entry.episodeIndex) + 1),
          current_play_time: position,
          current_total_time: duration,
          episode_count: Math.max(0, Math.floor(entry.episodeCount || 0)),
          read_timestamp_ms: Math.max(0, Math.floor(entry.updatedAtMs || 0)),
          book_type: 2,
          progress_rate: rate,
          player_cumulative_total_duration: position,
        },
      ],
      write_mode: 1,
    }),
  }
}

/* ---------------- favorites / likes ---------------- */

export function favoriteListRequest(): ApiRequestSpec {
  return { method: 'GET', url: `${APP_HOST_A}${PATHS.favoriteList}` }
}

export function favoriteInfoRequest(): ApiRequestSpec {
  return { method: 'GET', url: `${APP_HOST_A}${PATHS.favoriteInfo}` }
}

export function multiDetailRequest(seriesIds: string[]): ApiRequestSpec {
  const ids = Array.from(new Set(seriesIds.map((id) => requireNumericId(id, '剧集编号')))).slice(0, 50)
  if (!ids.length) throw new Error('缺少剧集编号')
  return {
    method: 'GET',
    url: joinUrl(APP_HOST_A, PATHS.multiDetail, { book_id: ids.join(','), book_type: '2' }),
  }
}

export function favoriteUpdateRequest(seriesId: string, add: boolean, now = Date.now()): ApiRequestSpec {
  const id = requireNumericId(seriesId, '剧集编号')
  const entry: Record<string, unknown> = {
    book_id: id,
    book_type: 2,
    modify_time: Math.floor(now),
    video_shelf_operate_type: add ? 0 : 1,
  }
  if (!add) entry.group_name = ''
  const body: Record<string, unknown> = {
    is_cancelled: false,
    update_bookshelf_video_list: [entry],
  }
  if (add) {
    body.shark_extra = {
      enter_from: 'MainActivity',
      previous_page: '',
      page_list: 'MainActivity',
      is_active_behavior: 'true',
      inactive_type: '0',
    }
  }
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.favoriteUpdate}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody(body),
  }
}

export function likesRequest(offset = 0, count = 50): ApiRequestSpec {
  return {
    method: 'GET',
    url: joinUrl(APP_HOST_A, PATHS.actionMget, {
      count: String(Math.max(1, Math.min(100, Math.floor(count)))),
      object_type_list: '6,15,10',
      offset: String(Math.max(0, Math.floor(offset))),
      action_type: '3',
    }),
  }
}

export function seriesLikeActionRequest(input: SeriesLikeInput): ApiRequestSpec {
  const seriesId = requireNumericId(input.seriesId, '剧集编号', 6, 30)
  const videoId = input.videoId ? requireNumericId(input.videoId, '分集编号', 6, 30) : ''
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.seriesAction}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody({
      action_type: input.liked ? 3 : 4,
      object_type: 6,
      object_id: videoId || seriesId,
      book_id: seriesId,
      video_id: videoId || seriesId,
      action_category: 0,
      action_reason_remark: '',
      has_aigc_content: false,
      modify_count: 1,
      business_param: {
        shark_param: {
          enter_from: 'ShortSeriesDetailActivity',
          previous_page: 'MainFragmentActivity',
          page_list: 'MainFragmentActivity,ShortSeriesDetailActivity',
        },
      },
    }),
  }
}

/* ---------------- comments / danmaku ---------------- */

export function commentListBody(seriesId: string, episodeId: string, cursor?: string): Record<string, unknown> {
  return {
    ...COMMENT_LIST_BASE,
    group_id: requireNumericId(episodeId, '分集编号'),
    comment_type: 4,
    sort: 1,
    count: 20,
    need_count: true,
    cursor: cursor || '',
    compliance_status: 0,
    business_param: {
      book_id: requireNumericId(seriesId, '剧集编号'),
      req_type: 0,
      need_count: true,
    },
  }
}

export function commentListRequest(seriesId: string, episodeId: string, cursor?: string): ApiRequestSpec {
  const id = requireNumericId(episodeId, '分集编号')
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentList(id)}`,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Comment-Source': '4',
      'Server-Channel': '18',
    },
    body: jsonBody(commentListBody(seriesId, id, cursor)),
  }
}

export function publishActionRequest(input: PublishInput): ApiRequestSpec {
  const allowed: PublishInput['kind'][] = ['comments', 'danmaku', 'replies', 'danmaku-replies']
  if (!allowed.includes(input.kind)) throw new Error('不支持的发送类型')
  const seriesId = requireNumericId(input.seriesId, '剧集编号')
  const videoId = requireNumericId(input.videoId, '分集编号')
  const raw = String(input.text ?? '')
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) throw new Error('文本包含控制字符')
  const text = raw.trim()
  const isDanmaku = input.kind === 'danmaku' || input.kind === 'danmaku-replies'
  const maxLength = isDanmaku ? MAX_DANMAKU_LENGTH : MAX_PUBLISH_COMMENT_LENGTH
  if (!text || Array.from(text).length > maxLength) {
    throw new Error(isDanmaku ? `弹幕需为 1–${MAX_DANMAKU_LENGTH} 字` : `评论需为 1–${MAX_PUBLISH_COMMENT_LENGTH} 字`)
  }
  const duration = Math.max(0, Math.floor(Number(input.durationMs) || 0))
  let offset = Math.max(0, Math.floor(Number(input.offsetMs) || 0))
  if (isDanmaku && duration > 0) {
    if (offset > duration + 5000) throw new Error('弹幕时间位置超出本集时长')
    if (offset >= duration) offset = Math.max(0, duration - 1)
  }

  if (input.kind === 'replies' || input.kind === 'danmaku-replies') {
    const target = input.replyTarget || {}
    const commentId = requireNumericId(target.commentId, '回复对象', 5, 30)
    const replyId = optionalNumericId(target.replyId)
    const userId = optionalNumericId(target.userId)
    const danmakuReply = input.kind === 'danmaku-replies'
    const body: Record<string, unknown> = {
      aid: 8662,
      group_id: videoId,
      group_type: 30,
      data_type: danmakuReply ? 20 : 4,
      commit_source: danmakuReply ? 1501 : 9,
      text,
      reply_to_comment_id: commentId,
      business_param: {
        book_id: seriesId,
        ignore_urge_rule: false,
        text_feature: {},
        has_aigc_content: false,
        offset: danmakuReply ? offset : 0,
        log_extra: {},
        ...(danmakuReply
          ? {
              shark_param: {
                enter_from: 'MainFragmentActivity',
                previous_page: '',
                page_list: 'MainFragmentActivity',
              },
            }
          : {}),
      },
    }
    if (!danmakuReply && replyId && /^[1-9][0-9]{4,29}$/.test(replyId)) body.reply_to_reply_id = replyId
    if (userId && /^[1-9][0-9]{4,29}$/.test(userId)) body.reply_to_userid = userId
    return {
      method: 'POST',
      url: `${APP_HOST_A}${PATHS.replyAdd}`,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: jsonBody(body),
    }
  }

  const danmaku = input.kind === 'danmaku'
  const business: Record<string, unknown> = {
    book_id: seriesId,
    ignore_urge_rule: false,
    offset: danmaku ? offset : 0,
  }
  if (!danmaku) {
    business.text_feature = {}
    business.has_aigc_content = false
    business.preset_text_id = ''
    business.log_extra = {}
  }
  const body: Record<string, unknown> = {
    aid: 8662,
    group_id: videoId,
    group_type: 30,
    data_type: danmaku ? 20 : 4,
    commit_source: danmaku ? 1500 : 3,
    text,
    business_param: business,
  }
  if (!danmaku) {
    body.rich_text = []
    body.image_data = []
  }
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentAdd}`,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(danmaku ? {} : { 'Comment-Source': '4', 'Server-Channel': '18' }),
    },
    body: jsonBody(body),
  }
}

export function commentActionRequest(input: CommentLikeInput): ApiRequestSpec {
  const commentId = requireNumericId(input.commentId, '评论编号', 5, 30)
  const danmaku = input.kind === 'danmaku'
  const body: Record<string, unknown> = danmaku
    ? {
        object_id: commentId,
        object_type: 2,
        action_type: input.liked ? 8 : 9,
        comment_type: 20,
        aid: 8662,
        business_param: {
          shark_param: {
            enter_from: 'MainFragmentActivity',
            previous_page: '',
            page_list: 'MainFragmentActivity',
            target: commentId,
            section_id: requireNumericId(input.videoId, '分集编号', 6, 30),
            action_source: 'default_digg_source',
          },
        },
      }
    : {
        object_id: commentId,
        object_type: 8,
        action_type: input.liked ? 8 : 9,
        comment_type: 4,
        business_param: {
          shark_param: {
            enter_from: 'MainFragmentActivity',
            previous_page: '',
            page_list: 'MainFragmentActivity',
          },
        },
      }
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentAction}`,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...(danmaku ? {} : { 'Comment-Source': '4', 'Server-Channel': '18' }),
    },
    body: jsonBody(body),
  }
}

export function commentDeleteRequest(input: CommentDeleteInput): ApiRequestSpec {
  const kind = input.kind || 'comments'
  const pair: Record<string, [number, number]> = {
    comments: [4, 4],
    replies: [4, 9],
    danmaku: [20, 4],
  }
  if (!pair[kind]) throw new Error('不支持的删除类型')
  const body: Record<string, unknown> = {
    comment_id: requireNumericId(input.commentId, '评论编号', 5, 30),
    service_id: pair[kind][0],
    data_type: pair[kind][1],
  }
  if (kind === 'danmaku') body.aid = 8662
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentDelete}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody(body),
  }
}

export function followUserRequest(input: FollowUserInput): ApiRequestSpec {
  const userId = requireNumericId(input.userId, '创作者编号', 5, 30)
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentAction}`,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: jsonBody({
      object_id: userId,
      object_type: 1,
      action_type: input.following ? 25 : 26,
      aid: 8662,
      business_param: {
        shark_param: {
          enter_from: 'ShortSeriesDetailActivity',
          previous_page: 'MainFragmentActivity',
          page_list: 'MainFragmentActivity,ShortSeriesDetailActivity',
        },
      },
    }),
  }
}

export function danmakuBody(
  seriesId: string,
  episodeId: string,
  durationMs: number,
  startMs: number,
  cursor = '',
): Record<string, unknown> {
  return {
    comment_source: 601,
    server_channel: 1000,
    group_id: requireNumericId(episodeId, '分集编号'),
    group_type: 30,
    comment_type: 20,
    sort: 1,
    count: 90,
    cursor,
    aid: 8662,
    compliance_status: 0,
    business_param: {
      book_id: requireNumericId(seriesId, '剧集编号'),
      start_offset_time: Math.max(0, Math.floor(Number(startMs) || 0)),
      playlet_item_duration: Math.max(0, Math.floor(Number(durationMs) || 0)),
      need_danmaku_guide_type: [1, 3, 4, 2],
    },
  }
}

export function danmakuRequest(
  seriesId: string,
  episodeId: string,
  durationMs: number,
  startMs = 0,
  cursor = '',
): ApiRequestSpec {
  const id = requireNumericId(episodeId, '分集编号')
  return {
    method: 'POST',
    url: `${APP_HOST_A}${PATHS.commentList(id)}`,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Comment-Source': '601',
      'Server-Channel': '1000',
    },
    body: jsonBody(danmakuBody(seriesId, id, durationMs, startMs, cursor)),
  }
}
