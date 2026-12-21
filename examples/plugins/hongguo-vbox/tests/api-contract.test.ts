// Offline contract tests for the M0 Hongguo API layer (fixtures + builders).
// No live network access: fixtures are parsed with the host `parseExactJSON`
// contract so 19-digit upstream ids stay strings just like in production.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseExactJSON } from '../src/protocol/crypto'
import { installNodeHostCrypto } from './node-host-crypto'
import {
  APP_HOST_A,
  APP_HOST_HL,
  APP_HOST_B,
  DANMAKU_WINDOW_MS,
  LOGIN_READY_COOKIE,
  LOGIN_URL,
  PATHS,
  appProfileRequest,
  appStatsRequest,
  commentActionRequest,
  commentDeleteRequest,
  commentListBody,
  commentListRequest,
  danmakuBody,
  danmakuCooldownMs,
  danmakuRequest,
  dedupeDanmaku,
  enrichFavorites,
  enrichHistory,
  extractFeedFlow,
  favoriteInfoRequest,
  favoriteListRequest,
  favoriteUpdateRequest,
  feedCellRequest,
  feedEntryRequest,
  followUserRequest,
  historyProgressRequest,
  historyRecordsRequest,
  likesRequest,
  multiDetailRequest,
  numericId,
  parseAppProfile,
  parseCommentsPage,
  parseDanmakuPage,
  parseFavorites,
  parseFeedPage,
  parseHistoryProgress,
  parseHistoryRecords,
  parseLikesPage,
  parseMultiDetailRows,
  parsePostedComment,
  parseSearchPage,
  parseUserStats,
  parseVideoDetail,
  parseWebsiteProfile,
  progressUploadRequest,
  publishActionRequest,
  safeImageUrl,
  searchCueRequest,
  searchRequest,
  searchSuggestRequest,
  seriesLikeActionRequest,
  videoDetailRequest,
  websiteProfileRequest,
} from '../src/api'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
function fixture<T = any>(name: string): T {
  const text = fs.readFileSync(path.join(here, 'fixtures', 'api', `${name}.json`), 'utf8')
  return parseExactJSON<T>(text)
}

let passed = 0
function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++
      console.log('  ok  ' + name)
    })
    .catch((error) => {
      console.error('FAIL  ' + name)
      throw error
    })
}

function queryOf(url: string): Record<string, string> {
  const out: Record<string, string> = {}
  const index = url.indexOf('?')
  if (index < 0) return out
  for (const part of url.slice(index + 1).split('&')) {
    if (!part) continue
    const [key, value = ''] = part.split('=')
    out[decodeURIComponent(key)] = decodeURIComponent(value)
  }
  return out
}

function bodyOf(spec: { body?: string }): any {
  assert.ok(spec.body, 'expected JSON body')
  return JSON.parse(spec.body)
}

async function main(): Promise<void> {
  await test('request builders: feed entry/cell contracts', () => {
    const entry = feedEntryRequest('16', {}, 1_766_000_000_000)
    assert.equal(entry.method, 'GET')
    assert.ok(entry.url.startsWith(`${APP_HOST_A}${PATHS.feedEntry}?`))
    const q = queryOf(entry.url)
    assert.equal(q.aid, '8662')
    assert.equal(q.tab_type, '16')
    assert.equal(q.client_template, '7')
    assert.equal(q.client_req_type, '1')
    assert.equal(q.offset, '0')
    assert.equal(q._rticket, '1766000000000')
    assert.equal(q.bottom_tab_type, '7')
    assert.equal(q.version_code, '73532')

    const next = feedEntryRequest('16', { sessionId: 'sess-1', offset: 12, filterIds: ['123', 'bad'] }, 1)
    const nq = queryOf(next.url)
    assert.equal(nq.session_id, 'sess-1')
    assert.equal(nq.offset, '12')
    assert.equal(nq.client_req_type, '2')
    assert.equal(nq.filter_ids, '123')

    const cell = feedCellRequest(
      { cellId: '9007199254740993123', planId: '1234567890123456789', versionTag: 'ft_v1' },
      ['1', '2', 'x'],
    )
    assert.ok(cell.url.startsWith(`${APP_HOST_A}${PATHS.feedCell}?`))
    const cq = queryOf(cell.url)
    assert.equal(cq.cell_id, '9007199254740993123')
    assert.equal(cq.plan_id, '1234567890123456789')
    assert.equal(cq.version_tag, 'ft_v1')
    assert.equal(cq.filter_ids, '1,2')
    assert.throws(() => feedCellRequest({ cellId: 'abc', planId: '1', versionTag: 'v' }))
  })

  await test('feed: parse entry page, flow and continuation cell', () => {
    const raw = fixture('feed')
    const flow = extractFeedFlow(raw, '16')
    assert.deepEqual(flow, {
      cellId: '9007199254740993123',
      planId: '1234567890123456789',
      versionTag: 'ft_v1_abc',
    })
    assert.equal(extractFeedFlow(raw, '39'), null)

    const page = parseFeedPage(raw, { tab: '16' })
    assert.equal(page.items.length, 2)
    assert.equal(page.sessionId, 'sess-feed-001')
    assert.equal(page.served, 2)
    assert.deepEqual(page.flow, flow)
    assert.equal(page.hasMore, true)
    const first = page.items[0]
    assert.equal(first.id, '7719437243676363801')
    assert.equal(first.title, '重生后我成了首富')
    assert.equal(first.cover, 'https://p3-novel.byteimg.com/cover1.jpg')
    assert.equal(first.episodeCount, 60)
    assert.equal(first.badge, '全 60 集')
    assert.equal(first.firstEpisodeVid, '7698308076092279832')
    assert.equal(first.groupId, '18800000000000000001')
    assert.equal(first.recommendInfo, '{"rec_group_id":18800000000000000001}')
    assert.deepEqual(first.tags, ['爽剧'])
    assert.equal(first.contentType, 1)
    assert.equal(first.showType, 407)
    const second = page.items[1]
    assert.equal(second.id, '7720137581140118552')
    assert.equal(second.firstEpisodeVid, '7720137581140118999')
    assert.equal(second.groupId, '7720137581140118552')
    assert.deepEqual(parseFeedPage(fixture('feed-cell'), { tab: '16', cell: true, flow }).items.map((i) => i.id), [
      '7719756167643155480',
    ])
    assert.throws(() => parseFeedPage(fixture('feed-cell'), { tab: '39', cell: true }))
  })

  await test('search: request builders and normalized page', () => {
    const req = searchRequest('重生', { offset: 10, passback: 'pb', searchId: 'sid' })
    assert.ok(req.url.startsWith('https://reading.snssdk.com/reading/bookapi/search/tab/v?'))
    const q = queryOf(req.url)
    assert.equal(q.query, '重生')
    assert.equal(q.offset, '10')
    assert.equal(q.count, '10')
    assert.equal(q.passback, 'pb')
    assert.equal(q.search_id, 'sid')
    assert.ok(searchSuggestRequest('a').url.includes(PATHS.searchSuggest))
    assert.ok(searchCueRequest('a').url.includes(PATHS.searchCue))
    assert.throws(() => searchRequest('   '))

    const page = parseSearchPage(fixture('search'))
    assert.equal(page.items.length, 2)
    assert.equal(page.nextOffset, 10)
    assert.equal(page.passback, 'pb-001')
    assert.equal(page.searchId, 'sid-001')
    assert.equal(page.hasMore, true)
    const first = page.items[0]
    assert.equal(first.id, '7719437243676363801')
    assert.equal(first.title, '重生后我成了首富') // <em> stripped
    assert.equal(first.cover, 'https://p3-novel.byteimg.com/cover1.jpg')
    assert.equal(first.playCount, 123456789)
    assert.equal(first.score, '9.2')
    assert.equal(first.vid, '7698308076092279832')
    assert.equal(first.badge, '全 60 集')
    assert.equal(page.items[1].cover, 'https://p6-novel.byteimg.com/cover2.jpg') // http upgraded
  })

  await test('detail: request body and parsed episodes/meta', () => {
    const req = videoDetailRequest('7719437243676363801')
    assert.equal(req.method, 'POST')
    assert.equal(req.url, `${APP_HOST_A}${PATHS.videoDetail}`)
    const body = bodyOf(req)
    assert.equal(body.series_id, '7719437243676363801')
    assert.equal(body.dr_scene, 'preload')
    assert.equal(body.biz_param.source, 7)
    assert.equal(body.biz_param.need_all_video_definition, false)
    assert.ok(body.biz_param.image_shrink_datas_str)

    const detail = parseVideoDetail(fixture('detail'), '7719437243676363801')
    assert.equal(detail.series.id, '7719437243676363801')
    assert.equal(detail.series.title, '重生后我成了首富')
    assert.equal(detail.series.episodeCount, 2)
    assert.equal(detail.status, '已完结')
    assert.equal(detail.playCount, 987654321)
    assert.equal(detail.followedCount, 5000)
    assert.equal(detail.copyright, '红果')
    assert.deepEqual(detail.categories, ['逆袭', '都市'])
    assert.deepEqual(detail.series.tags, ['爽剧'])
    assert.deepEqual(detail.episodes.map((e) => e.index), [1, 2])
    assert.equal(detail.episodes[0].vid, '7698308076092279832')
    assert.equal(detail.episodes[0].title, '') // misleading intro duplication cleared
    assert.equal(detail.episodes[0].commentCount, 45)
    assert.equal(detail.episodes[0].diggCount, 67)
    assert.equal(detail.episodes[1].title, '第2集')
    assert.equal(detail.celebrities[0].name, '演员甲')
    assert.equal(detail.celebrities[0].role, '男主')
  })

  await test('profile/stats: app and website normalization', () => {
    const body = appProfileRequest()
    assert.equal(body.url, `${APP_HOST_A}${PATHS.userInfo}`)
    assert.equal(appStatsRequest().url, `${APP_HOST_A}${PATHS.userBasicInfo}`)
    const web = websiteProfileRequest()
    assert.ok(web.url.startsWith('https://hongguoduanju.com/passport/account/info/v2/?'))
    assert.equal(queryOf(web.url).aid, '513755')
    assert.equal(queryOf(web.url).account_sdk_source, 'web')
    assert.equal(web.headers?.Referer, 'https://hongguoduanju.com/')

    const profile = parseAppProfile(fixture('profile-app'))
    assert.equal(profile.id, '1234567890123456789')
    assert.equal(profile.nickname, '红果用户甲')
    assert.equal(profile.avatarUrl, 'https://p3-novel.byteimg.com/avatar.jpg')
    const website = parseWebsiteProfile(fixture('profile-website'))
    assert.equal(website.nickname, '网站昵称')
    assert.equal(website.avatarUrl, 'https://p3-novel.byteimg.com/avatar.jpg')
    const stats = parseUserStats(fixture('stats'))
    assert.deepEqual(stats, {
      follows: 12,
      fans: 34,
      likes: 56,
      signature: '这个人很懒，什么都没有留下',
    })
    assert.deepEqual(parseUserStats({ code: 0, data: {} }), {
      follows: null,
      fans: null,
      likes: null,
      signature: '',
    })
  })

  await test('history: progress/records parsing, enrichment and upload builder', () => {
    assert.ok(historyProgressRequest().url.includes('book_types=2'))
    assert.ok(historyRecordsRequest().url.includes('full_field=true'))
    const progress = parseHistoryProgress(fixture('history-progress'))
    assert.equal(progress.length, 2)
    assert.equal(progress[0].seriesId, '7719437243676363801')
    assert.equal(progress[0].episodeId, '7698308076092279832')
    assert.equal(progress[0].episodeIndex, 1)
    assert.equal(progress[0].positionMs, 12345)
    assert.equal(progress[0].durationMs, 95000)
    assert.equal(progress[0].updatedAt, 1766000000000)
    assert.equal(progress[0].episodeCount, 60)
    assert.equal(progress[1].seriesId, '7719756167643155480')

    const records = parseHistoryRecords(fixture('history-records'))
    assert.equal(records.length, 2) // deleted entry skipped
    assert.equal(records[0].seriesTitle, '重生后我成了首富')
    assert.equal(records[0].cover, 'https://p3-novel.byteimg.com/cover1.jpg')
    assert.equal(records[0].updatedAt, 1766000000000)
    assert.equal(records[1].seriesTitle, '续作')

    const details = parseMultiDetailRows(fixture('multi-detail'))
    assert.equal(details.get('7719437243676363801')?.title, '重生后我成了首富')
    assert.equal(details.get('7720137581140118552')?.cover, 'https://p6-novel.byteimg.com/cover2.jpg')
    const enriched = enrichHistory(progress, details)
    assert.equal(enriched[0].seriesTitle, '重生后我成了首富')
    assert.equal(enriched[0].cover, 'https://p3-novel.byteimg.com/cover1.jpg')

    const upload = progressUploadRequest({
      seriesId: '7719437243676363801',
      episodeId: '7698308076092279832',
      episodeIndex: 1,
      episodeCount: 60,
      positionMs: 12345,
      durationMs: 50000,
      updatedAtMs: 1766000000000,
    })
    assert.equal(upload.method, 'POST')
    assert.ok(upload.url.endsWith(PATHS.readProgressUpload))
    const ub = bodyOf(upload)
    assert.equal(ub.write_mode, 1)
    assert.equal(ub.books[0].book_id, '7719437243676363801')
    assert.equal(ub.books[0].item_id, '7698308076092279832')
    assert.equal(ub.books[0].vid_index, 2)
    assert.equal(ub.books[0].current_play_time, 12345)
    assert.equal(ub.books[0].progress_rate, '0.2469')
  })

  await test('favorites/likes: parsers, enrichment and action builders', () => {
    assert.equal(favoriteListRequest().url, `${APP_HOST_A}${PATHS.favoriteList}`)
    assert.equal(favoriteInfoRequest().url, `${APP_HOST_A}${PATHS.favoriteInfo}`)
    const multi = multiDetailRequest(['7719437243676363801', '7720137581140118552'])
    assert.equal(queryOf(multi.url).book_id, '7719437243676363801,7720137581140118552')

    const light = parseFavorites(fixture('favorites-light'))
    assert.equal(light.length, 2)
    assert.equal(light[0].id, '7719437243676363801')
    assert.equal(light[0].title, '剧集 7719437243676363801')
    assert.equal(light[0].collectedAt, 1766000000000)
    const info = parseFavorites(fixture('favorites-info'))
    assert.equal(info[0].title, '重生后我成了首富')
    assert.equal(info[0].episodeCount, 60)
    const details = parseMultiDetailRows(fixture('multi-detail'))
    const enriched = enrichFavorites(light, details)
    assert.equal(enriched[0].title, '重生后我成了首富')
    assert.equal(enriched[0].description, '剧情简介')
    assert.equal(enriched[0].episodeCount, 60)
    assert.equal(enriched[1].cover, 'https://p6-novel.byteimg.com/cover2.jpg')
    assert.deepEqual(parseFavorites({ code: 0, data: { video_shelf_info: null } }), [])
    assert.throws(() => parseFavorites({ code: 0, data: {} }))

    const favAdd = favoriteUpdateRequest('7719437243676363801', true, 1766000000000)
    assert.equal(favAdd.method, 'POST')
    const favAddBody = bodyOf(favAdd)
    assert.equal(favAddBody.is_cancelled, false)
    assert.equal(favAddBody.update_bookshelf_video_list[0].video_shelf_operate_type, 0)
    assert.equal(favAddBody.update_bookshelf_video_list[0].modify_time, 1766000000000)
    assert.ok(favAddBody.shark_extra)
    const favDelBody = bodyOf(favoriteUpdateRequest('7719437243676363801', false))
    assert.equal(favDelBody.update_bookshelf_video_list[0].video_shelf_operate_type, 1)
    assert.equal(favDelBody.update_bookshelf_video_list[0].group_name, '')
    assert.equal(favDelBody.shark_extra, undefined)

    const likesReq = likesRequest(10, 50)
    assert.ok(likesReq.url.startsWith(`${APP_HOST_A}${PATHS.actionMget}?`))
    const lq = queryOf(likesReq.url)
    assert.equal(lq.offset, '10')
    assert.equal(lq.count, '50')
    assert.equal(lq.object_type_list, '6,15,10')
    assert.equal(lq.action_type, '3')
    const likes = parseLikesPage(fixture('likes'))
    assert.equal(likes.items.length, 2)
    assert.equal(likes.hasMore, true)
    assert.equal(likes.nextOffset, 50)
    assert.equal(likes.items[0].id, '7719437243676363801')
    assert.equal(likes.items[0].likedAt, 1766000000000)
    assert.equal(likes.items[1].likedAt, 1765000000000)
    assert.equal(likes.items[1].cover, 'https://p6-novel.byteimg.com/cover2.jpg')

    const likeOn = bodyOf(seriesLikeActionRequest({ seriesId: '7719437243676363801', liked: true }))
    assert.equal(likeOn.action_type, 3)
    assert.equal(likeOn.object_type, 6)
    assert.equal(likeOn.object_id, '7719437243676363801')
    assert.equal(likeOn.video_id, '7719437243676363801')
    const likeOff = bodyOf(
      seriesLikeActionRequest({ seriesId: '7719437243676363801', videoId: '7698308076092279832', liked: false }),
    )
    assert.equal(likeOff.action_type, 4)
    assert.equal(likeOff.video_id, '7698308076092279832')
    assert.throws(() => seriesLikeActionRequest({ seriesId: '123', liked: true }))
  })

  await test('comments: list/post parsing and publish/action/delete builders', () => {
    const listReq = commentListRequest('7719437243676363801', '7698308076092279832', '{"offset":10}')
    assert.equal(listReq.url, `${APP_HOST_A}/novel/commentapi/comment/list/7698308076092279832/v1/`)
    const body = bodyOf(listReq)
    assert.equal(body.comment_source, 4)
    assert.equal(body.comment_type, 4)
    assert.equal(body.group_id, '7698308076092279832')
    assert.equal(body.business_param.book_id, '7719437243676363801')
    assert.equal(body.cursor, '{"offset":10}')
    assert.equal(commentListBody('7719437243676363801', '7698308076092279832').cursor, '')

    const page = parseCommentsPage(fixture('comments'), '7719437243676363801', '7698308076092279832')
    assert.equal(page.comments.length, 1)
    assert.equal(page.nextCursor, '{"offset":20}')
    const comment = page.comments[0]
    assert.equal(comment.id, '7512345678901234567')
    assert.equal(comment.author, '观众甲')
    assert.equal(comment.avatarUrl, 'https://p3-novel.byteimg.com/u1.jpg')
    assert.equal(comment.text, '太好看了')
    assert.equal(comment.createdAt, 1766000000000)
    assert.equal(comment.likes, 12)

    // Another episode has only conflicting rows -> reject instead of showing wrong comments.
    assert.throws(
      () => parseCommentsPage(fixture('comments'), '7719437243676363801', '9999999999999999999'),
      /不一致/,
    )
    const posted = parsePostedComment(fixture('comment-posted'), '7719437243676363801', '7698308076092279832')
    assert.equal(posted?.id, '7512345678901234999')
    assert.equal(posted?.text, '新发布的评论')
    assert.equal(parsePostedComment(fixture('comment-posted'), '7719437243676363801', '999'), null)
    assert.throws(
      () => parseCommentsPage({ code: 1003, data: {} }, '7719437243676363801', '7698308076092279832'),
      /登录会话已失效/,
    )

    const normal = publishActionRequest({
      kind: 'comments',
      seriesId: '7719437243676363801',
      videoId: '7698308076092279832',
      text: '  好看  ',
    })
    assert.equal(normal.url, `${APP_HOST_A}${PATHS.commentAdd}`)
    const nb = bodyOf(normal)
    assert.equal(nb.text, '好看')
    assert.equal(nb.data_type, 4)
    assert.equal(nb.commit_source, 3)
    assert.equal(nb.business_param.offset, 0)
    assert.equal(nb.business_param.book_id, '7719437243676363801')

    const danmaku = publishActionRequest({
      kind: 'danmaku',
      seriesId: '7719437243676363801',
      videoId: '7698308076092279832',
      text: '前方高能',
      offsetMs: 83000,
      durationMs: 80000,
    })
    const db = bodyOf(danmaku)
    assert.equal(db.data_type, 20)
    assert.equal(db.commit_source, 1500)
    assert.equal(db.business_param.offset, 79999)
    assert.throws(() =>
      publishActionRequest({
        kind: 'danmaku',
        seriesId: '7719437243676363801',
        videoId: '7698308076092279832',
        text: '超时',
        offsetMs: 90000,
        durationMs: 80000,
      }),
    )

    const reply = publishActionRequest({
      kind: 'replies',
      seriesId: '7719437243676363801',
      videoId: '7698308076092279832',
      text: '回复你',
      replyTarget: { commentId: '7512345678901234567', replyId: '7512345678901234001', userId: '9876543210' },
    })
    assert.equal(reply.url, `${APP_HOST_A}${PATHS.replyAdd}`)
    const rb = bodyOf(reply)
    assert.equal(rb.reply_to_comment_id, '7512345678901234567')
    assert.equal(rb.reply_to_reply_id, '7512345678901234001')
    assert.equal(rb.reply_to_userid, '9876543210')
    assert.equal(rb.data_type, 4)
    assert.equal(rb.commit_source, 9)

    const dmReply = bodyOf(
      publishActionRequest({
        kind: 'danmaku-replies',
        seriesId: '7719437243676363801',
        videoId: '7698308076092279832',
        text: '弹幕回复',
        offsetMs: 1500,
        replyTarget: { commentId: '7512345678901234567' },
      }),
    )
    assert.equal(dmReply.data_type, 20)
    assert.equal(dmReply.commit_source, 1501)
    assert.equal(dmReply.business_param.offset, 1500)
    assert.ok(dmReply.business_param.shark_param)

    const likeComment = bodyOf(commentActionRequest({ commentId: '7512345678901234567', liked: true }))
    assert.equal(likeComment.object_type, 8)
    assert.equal(likeComment.action_type, 8)
    assert.equal(likeComment.comment_type, 4)
    const likeDanmaku = bodyOf(
      commentActionRequest({ kind: 'danmaku', commentId: '7512345678901234567', videoId: '7698308076092279832', liked: false }),
    )
    assert.equal(likeDanmaku.object_type, 2)
    assert.equal(likeDanmaku.action_type, 9)
    assert.equal(likeDanmaku.business_param.shark_param.section_id, '7698308076092279832')
    const deleted = bodyOf(commentDeleteRequest({ kind: 'danmaku', commentId: '7512345678901234567' }))
    assert.equal(deleted.service_id, 20)
    assert.equal(deleted.data_type, 4)
    assert.equal(deleted.aid, 8662)
    const followed = bodyOf(followUserRequest({ userId: '9876543210', following: true }))
    assert.equal(followed.object_type, 1)
    assert.equal(followed.action_type, 25)

    assert.throws(() =>
      publishActionRequest({
        kind: 'danmaku',
        seriesId: '7719437243676363801',
        videoId: '7698308076092279832',
        text: 'x'.repeat(51),
      }),
    )
    assert.throws(() =>
      publishActionRequest({
        kind: 'comments',
        seriesId: '7719437243676363801',
        videoId: '7698308076092279832',
        text: 'x'.repeat(501),
      }),
    )
  })

  await test('danmaku: request body, window parsing, dedupe and cooldown', () => {
    const req = danmakuRequest('7719437243676363801', '7698308076092279832', 95000, 0, '')
    assert.equal(req.url, `${APP_HOST_A}/novel/commentapi/comment/list/7698308076092279832/v1/`)
    const body = bodyOf(req)
    assert.equal(body.comment_source, 601)
    assert.equal(body.server_channel, 1000)
    assert.equal(body.comment_type, 20)
    assert.equal(body.count, 90)
    assert.equal(body.group_id, '7698308076092279832')
    assert.deepEqual(body.business_param.need_danmaku_guide_type, [1, 3, 4, 2])
    assert.equal(body.business_param.playlet_item_duration, 95000)
    assert.equal(danmakuBody('7719437243676363801', '7698308076092279832', 1000, 5000).business_param.start_offset_time, 5000)

    const page = parseDanmakuPage(fixture('danmaku'), 0)
    assert.deepEqual(page.items.map((i) => [i.offsetMs, i.text]), [
      [800, '哈哈'],
      [1200, '前方高能'],
    ])
    assert.equal(page.items[1].id, '7512345678901235001')
    assert.equal(page.items[1].diggCount, 5)
    assert.equal(page.nextStartMs, 30000)
    assert.equal(page.cursor, 'cursor-2')
    assert.equal(page.hasMore, false)

    assert.deepEqual(parseDanmakuPage(null, 5000), {
      items: [],
      nextStartMs: 5000 + DANMAKU_WINDOW_MS,
      cursor: '',
      hasMore: false,
    })
    // A server next start not advancing beyond the current window falls back to +30s.
    assert.equal(parseDanmakuPage(fixture('danmaku'), 30000).nextStartMs, 60000)

    const deduped = dedupeDanmaku([
      { id: '2', offsetMs: 500, text: 'b', diggCount: 0 },
      { id: '1', offsetMs: 500, text: 'a', diggCount: 0 },
      { id: '', offsetMs: 100, text: 'anon', diggCount: 0 },
      { id: '', offsetMs: 100, text: 'anon', diggCount: 1 },
      { id: '', offsetMs: 100, text: 'anon2', diggCount: 0 },
    ])
    assert.deepEqual(deduped.map((i) => [i.offsetMs, i.id || i.text, i.diggCount]), [
      [100, 'anon', 1],
      [100, 'anon2', 0],
      [500, '1', 0],
      [500, '2', 0],
    ])

    try {
      parseDanmakuPage(fixture('danmaku-error'), 0)
      assert.fail('expected danmaku error')
    } catch (error: any) {
      assert.equal(error.code, 429)
      assert.equal(error.cooldownMs, 5000)
      assert.match(error.message, /弹幕接口暂不可用/)
    }
    assert.equal(danmakuCooldownMs('{"max_ban_time": 7}'), 7000)
    assert.equal(danmakuCooldownMs('not json'), 0)
  })

  await test('shared helpers: ids, safe image urls and login constants', () => {
    assert.equal(numericId(0, '001', '7719437243676363801'), '7719437243676363801')
    assert.equal(numericId('abc', null, undefined), '')
    assert.equal(safeImageUrl('http://p3-novel.byteimg.com/a.jpg'), 'https://p3-novel.byteimg.com/a.jpg')
    assert.equal(safeImageUrl('//p3-novel.byteimg.com/a.jpg'), 'https://p3-novel.byteimg.com/a.jpg')
    assert.equal(safeImageUrl('https://user:pass@example.com/a.jpg'), '')
    assert.equal(safeImageUrl('https://example.com/a b.jpg'), '')
    assert.equal(safeImageUrl('data:image/png;base64,aaaa'), '')
    assert.equal(
      safeImageUrl(
        'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc123~tplv-sdwea5s0k2-goodsp-aifit:400:0.heic?lk3s=abc&x-expires=1&x-signature=x',
      ),
      'https://p3-novel.byteimg.com/novel-pic/abc123~tplv-shrink:640:0.image',
    )
    assert.equal(
      safeImageUrl('https://p6-reading-sign.fqnovelpic.com/novel-pic/xyz~tplv-x.jpeg?x=1'),
      'https://p3-novel.byteimg.com/novel-pic/xyz~tplv-shrink:640:0.image',
    )
    assert.equal(
      safeImageUrl('https://p3-reading-sign.fqnovelpic.com/tos-cn-i-0000/a~tplv-x.heic'),
      '',
    )
    assert.equal(safeImageUrl('https://example.com/cover.heic'), '')
    assert.equal(safeImageUrl('https://p3-novel.byteimg.com/novel-pic/a~tplv.image'), 'https://p3-novel.byteimg.com/novel-pic/a~tplv.image')
    assert.equal(LOGIN_URL, 'https://hongguoduanju.com/')
    assert.equal(LOGIN_READY_COOKIE, 'sessionid')
    assert.equal(APP_HOST_B, 'https://api5-normal-sinfonlineb.fqnovel.com')
    assert.equal(APP_HOST_HL, 'https://api5-normal-hl.fqnovel.com')
  })

  console.log(`api-contract: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
