// Offline tests for comment list/publish/like/delete and danmaku window/send.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'

import { installNodeHostCrypto } from './node-host-crypto'
import {
  deleteComment,
  likeComment,
  loadComments,
  publishComment,
} from '../src/services/comments'
import { loadDanmakuWindow, sendDanmaku } from '../src/services/danmaku'
import { resetRecommendIdentity } from '../src/services/recommend'
import type { HttpFn, HttpResult } from '../src/protocol/types'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
function fixture(name: string): string {
  return fs.readFileSync(path.join(here, 'fixtures', 'api', `${name}.json`), 'utf8')
}
const fixtures = {
  comments: fixture('comments'),
  posted: fixture('comment-posted'),
  danmaku: fixture('danmaku'),
  danmakuError: fixture('danmaku-error'),
}

const identity = {
  deviceID: '1234567890123456789',
  installID: '2234567890123456789',
  cdid: '11111111-2222-4333-8444-555555555555',
  egdi: 'egdi-test',
}

interface Recorded {
  method: string
  url: string
  headers: Record<string, string>
  body: string
}

function result(status: number, body: string): HttpResult {
  return { status, body: Buffer.from(body), headers: {}, cookies: {}, location: '' }
}

function makeHttp(reply: (call: Recorded) => HttpResult) {
  const calls: Recorded[] = []
  const http: HttpFn = async (method, url, headers = {}, body) => {
    const call: Recorded = {
      method,
      url,
      headers: { ...headers },
      body: body ? Buffer.from(body).toString('utf8') : '',
    }
    calls.push(call)
    if (url.includes('/service/2/device_register/')) {
      return result(200, JSON.stringify({ device_id_str: identity.deviceID, install_id_str: identity.installID, klink_egdi: identity.egdi }))
    }
    if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
    return reply(call)
  }
  return { http, calls }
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

async function main(): Promise<void> {
  await test('loadComments signs the list POST and parses visible scoped comments', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp((call) =>
      call.url.includes('/novel/commentapi/comment/list/7698308076092279832/v1/')
        ? result(200, fixtures.comments)
        : result(404, '{}'),
    )
    const page = await loadComments(http, '7719437243676363801', '7698308076092279832', '', 1_766_000_000_000)
    assert.equal(page.comments.length, 1)
    assert.equal(page.comments[0].id, '7512345678901234567')
    assert.equal(page.comments[0].author, '观众甲')
    assert.equal(page.comments[0].text, '太好看了')
    assert.equal(page.comments[0].avatarUrl, 'https://p3-novel.byteimg.com/u1.jpg')
    assert.equal(page.comments[0].createdAt, 1766000000000)
    assert.equal(page.comments[0].likes, 12)
    assert.equal(page.nextCursor, '{"offset":20}')
    const call = calls.find((c) => c.url.includes('/novel/commentapi/comment/list/'))
    assert.ok(call)
    assert.equal(call!.method, 'POST')
    assert.ok(call!.headers['X-Medusa'])
    assert.ok(call!.headers['X-SS-STUB'])
    assert.equal(call!.headers['Comment-Source'], '4')
    assert.equal(call!.headers['Server-Channel'], '18')
    const body = JSON.parse(call!.body)
    assert.equal(body.comment_source, 4)
    assert.equal(body.group_id, '7698308076092279832')
    assert.equal(body.comment_type, 4)
    assert.equal(body.business_param.book_id, '7719437243676363801')
    assert.equal(body.cursor, '')
  })

  await test('publishComment parses the posted comment and reports auth expiry', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp((call) =>
      call.url.includes('/novel/commentapi/comment/add/v1/')
        ? result(200, call.body.includes('expired') ? JSON.stringify({ code: 1003 }) : fixtures.posted)
        : result(404, '{}'),
    )
    const posted = await publishComment(http, {
      kind: 'comments',
      seriesId: '7719437243676363801',
      videoId: '7698308076092279832',
      text: '新发布的评论',
    })
    assert.ok(posted)
    assert.equal(posted!.id, '7512345678901234999')
    assert.equal(posted!.author, '我')
    assert.equal(posted!.text, '新发布的评论')
    assert.equal(posted!.likes, 0)
    const call = calls.find((c) => c.url.includes('/novel/commentapi/comment/add/v1/'))
    assert.ok(call)
    assert.ok(call!.headers['X-Medusa'])
    const body = JSON.parse(call!.body)
    assert.equal(body.aid, 8662)
    assert.equal(body.group_id, '7698308076092279832')
    assert.equal(body.data_type, 4)
    assert.equal(body.commit_source, 3)
    assert.equal(body.text, '新发布的评论')
    assert.equal(body.business_param.book_id, '7719437243676363801')
    await assert.rejects(
      () =>
        publishComment(http, {
          kind: 'comments',
          seriesId: '7719437243676363801',
          videoId: '7698308076092279832',
          text: 'expired',
        }),
      /登录会话已失效/,
    )
  })

  await test('likeComment / deleteComment sign action bodies and validate responses', async () => {
    resetRecommendIdentity()
    let mode = 'ok'
    const { http, calls } = makeHttp((call) => {
      if (mode === 'base-error') return result(200, JSON.stringify({ BaseResp: { StatusCode: 103006 } }))
      if (mode === 'code-error') return result(200, JSON.stringify({ code: 110001 }))
      return result(200, JSON.stringify({ code: 0 }))
    })
    await likeComment(http, { commentId: '7512345678901234999', liked: true }, 1_766_000_000_000)
    await likeComment(http, { commentId: '7512345678901234999', liked: false }, 1_766_000_100_000)
    await deleteComment(http, { commentId: '7512345678901234999', kind: 'comments' }, 1_766_000_200_000)
    const actionCalls = calls.filter((c) => c.url.includes('/novel/commentapi/comment/do_action/v1/'))
    assert.equal(actionCalls.length, 2)
    const onBody = JSON.parse(actionCalls[0].body)
    assert.equal(onBody.object_id, '7512345678901234999')
    assert.equal(onBody.object_type, 8)
    assert.equal(onBody.action_type, 8)
    assert.equal(onBody.comment_type, 4)
    assert.equal(JSON.parse(actionCalls[1].body).action_type, 9)
    const deleteCall = calls.find((c) => c.url.includes('/novel/commentapi/comment/del/v1/'))
    assert.ok(deleteCall)
    const deleteBody = JSON.parse(deleteCall!.body)
    assert.equal(deleteBody.comment_id, '7512345678901234999')
    assert.equal(deleteBody.service_id, 4)
    assert.equal(deleteBody.data_type, 4)

    mode = 'base-error'
    await assert.rejects(
      () => likeComment(http, { commentId: '7512345678901234999', liked: true }),
      /登录会话已失效/,
    )
    mode = 'code-error'
    await assert.rejects(
      () => likeComment(http, { commentId: '7512345678901234999', liked: true }),
      /错误码 110001/,
    )
  })

  await test('loadDanmakuWindow parses windows, sorts offsets and exposes cooldown errors', async () => {
    resetRecommendIdentity()
    let errorMode = false
    const { http, calls } = makeHttp((call) =>
      errorMode ? result(200, fixtures.danmakuError) : result(200, fixtures.danmaku),
    )
    const page = await loadDanmakuWindow(
      http,
      '7719437243676363801',
      '7698308076092279832',
      95_000,
      0,
      '',
      1_766_000_000_000,
    )
    assert.deepEqual(page.items.map((item) => item.offsetMs), [800, 1200])
    assert.equal(page.items[0].text, '哈哈')
    assert.equal(page.items[1].text, '前方高能')
    assert.equal(page.items[1].diggCount, 5)
    assert.equal(page.nextStartMs, 30000)
    assert.equal(page.cursor, 'cursor-2')
    assert.equal(page.hasMore, false)
    const call = calls.find((c) => c.url.includes('/novel/commentapi/comment/list/'))
    assert.ok(call)
    assert.ok(call!.headers['X-Medusa'])
    assert.equal(call!.headers['Comment-Source'], '601')
    assert.equal(call!.headers['Server-Channel'], '1000')
    const body = JSON.parse(call!.body)
    assert.equal(body.comment_type, 20)
    assert.equal(body.count, 90)
    assert.equal(body.business_param.start_offset_time, 0)
    assert.equal(body.business_param.playlet_item_duration, 95000)
    assert.equal(body.business_param.book_id, '7719437243676363801')

    errorMode = true
    await assert.rejects(
      () => loadDanmakuWindow(http, '7719437243676363801', '7698308076092279832', 95_000),
      (error: unknown) => {
        const record = error as { code?: unknown; cooldownMs?: unknown; message?: unknown }
        return record.code === 429 && record.cooldownMs === 5000 && /429/.test(String(record.message))
      },
    )
  })

  await test('sendDanmaku signs danmaku publish body and checks action status', async () => {
    resetRecommendIdentity()
    let replyJson = JSON.stringify({ BaseResp: { StatusCode: 0 } })
    const { http, calls } = makeHttp(() => result(200, replyJson))
    await sendDanmaku(
      http,
      {
        kind: 'danmaku',
        seriesId: '7719437243676363801',
        videoId: '7698308076092279832',
        text: '冲刺',
        offsetMs: 1200,
        durationMs: 60000,
      },
      1_766_000_000_000,
    )
    const call = calls.find((c) => c.url.includes('/novel/commentapi/comment/add/v1/'))
    assert.ok(call)
    assert.ok(call!.headers['X-Medusa'])
    const body = JSON.parse(call!.body)
    assert.equal(body.data_type, 20)
    assert.equal(body.commit_source, 1500)
    assert.equal(body.text, '冲刺')
    assert.equal(body.business_param.offset, 1200)
    assert.equal(body.business_param.book_id, '7719437243676363801')
    replyJson = JSON.stringify({ BaseResp: { StatusCode: 103006 } })
    await assert.rejects(
      () =>
        sendDanmaku(http, {
          kind: 'danmaku',
          seriesId: '7719437243676363801',
          videoId: '7698308076092279832',
          text: '再发一条',
          offsetMs: 2000,
          durationMs: 60000,
        }),
      /登录会话已失效/,
    )
  })

  console.log(`comments-danmaku: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
