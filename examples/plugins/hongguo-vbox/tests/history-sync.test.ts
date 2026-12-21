// Offline tests for cloud watch history loading and progress upload.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'

import { installNodeHostCrypto } from './node-host-crypto'
import { loadRemoteHistory, uploadProgress } from '../src/services/history-sync'
import { resetRecommendIdentity } from '../src/services/recommend'
import type { HttpFn, HttpResult } from '../src/protocol/types'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
function fixture(name: string): string {
  return fs.readFileSync(path.join(here, 'fixtures', 'api', `${name}.json`), 'utf8')
}
const fixtures = {
  progress: fixture('history-progress'),
  records: fixture('history-records'),
  multiDetail: fixture('multi-detail'),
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

function makeHttp(handlers: Array<{ match: (call: Recorded) => boolean; reply: (call: Recorded) => HttpResult }>) {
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
    for (const handler of handlers) {
      if (handler.match(call)) return handler.reply(call)
    }
    return result(404, '{}')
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
  await test('loadRemoteHistory signs progress query and enriches titles via multi-detail', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/read_progress/list/v1/'), reply: () => result(200, fixtures.progress) },
      { match: (c) => c.url.includes('/reading/bookapi/multi-detail/v1/'), reply: () => result(200, fixtures.multiDetail) },
    ])
    const entries = await loadRemoteHistory(http, 1_766_000_000_000)
    assert.equal(entries.length, 2)
    assert.equal(entries[0].seriesId, '7719437243676363801')
    assert.equal(entries[0].seriesTitle, '重生后我成了首富')
    assert.equal(entries[0].episodeId, '7698308076092279832')
    assert.equal(entries[0].episodeIndex, 1)
    assert.equal(entries[0].positionMs, 12345)
    assert.equal(entries[0].durationMs, 95000)
    assert.equal(entries[0].cover, 'https://p3-novel.byteimg.com/cover1.jpg')
    assert.equal(entries[1].seriesId, '7719756167643155480')
    const progressCall = calls.find((c) => c.url.includes('/reading/bookapi/read_progress/list/v1/'))
    assert.ok(progressCall)
    assert.equal(progressCall!.method, 'GET')
    assert.ok(progressCall!.headers['X-Medusa'])
    const q = new URL(progressCall!.url).searchParams
    assert.equal(q.get('book_types'), '2')
    assert.equal(q.get('limit'), '50')
    assert.equal(q.get('device_id'), identity.deviceID)
    assert.equal(q.get('version_code'), '74332')
    const detailCall = calls.find((c) => c.url.includes('/reading/bookapi/multi-detail/v1/'))
    assert.ok(detailCall)
    assert.equal(new URL(detailCall!.url).searchParams.get('book_id'), '7719437243676363801,7719756167643155480')
  })

  await test('loadRemoteHistory falls back to records when progress is unavailable', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/read_progress/list/v1/'), reply: () => result(200, JSON.stringify({ code: 1003 })) },
      { match: (c) => c.url.includes('/reading/bookapi/read_history/list/v1/'), reply: () => result(200, fixtures.records) },
      { match: (c) => c.url.includes('/reading/bookapi/multi-detail/v1/'), reply: () => result(200, fixtures.multiDetail) },
    ])
    const entries = await loadRemoteHistory(http)
    assert.equal(entries.length, 2)
    assert.equal(entries[0].seriesTitle, '重生后我成了首富')
    assert.equal(entries[0].episodeIndex, 0)
    assert.equal(entries[0].positionMs, 5000)
    assert.equal(entries[0].durationMs, 95000)
    assert.equal(entries[1].seriesTitle, '续作')
    const recordsCall = calls.find((c) => c.url.includes('/reading/bookapi/read_history/list/v1/'))
    assert.ok(recordsCall)
    assert.ok(recordsCall!.headers['X-Medusa'])
    const q = new URL(recordsCall!.url).searchParams
    assert.equal(q.get('full_field'), 'true')
    assert.equal(q.get('book_type'), '2')
    assert.equal(q.get('device_id'), identity.deviceID)
  })

  await test('uploadProgress signs POST body with progress fields', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/read_progress/upload/v1/'), reply: () => result(200, JSON.stringify({ code: 0 })) },
    ])
    await uploadProgress(
      http,
      {
        seriesId: '7719437243676363801',
        episodeId: '7698308076092279832',
        episodeIndex: 1,
        episodeCount: 60,
        positionMs: 12345,
        durationMs: 50000,
        updatedAtMs: 1_766_000_000_000,
      },
      1_766_000_000_000,
    )
    const call = calls.find((c) => c.url.includes('/reading/bookapi/read_progress/upload/v1/'))
    assert.ok(call)
    assert.equal(call!.method, 'POST')
    assert.ok(call!.headers['X-Medusa'])
    assert.ok(call!.headers['X-SS-STUB'])
    assert.equal(call!.headers['Content-Type'], 'application/json; charset=utf-8')
    const body = JSON.parse(call!.body)
    assert.equal(body.write_mode, 1)
    assert.equal(body.books[0].book_id, '7719437243676363801')
    assert.equal(body.books[0].item_id, '7698308076092279832')
    assert.equal(body.books[0].vid_index, 2)
    assert.equal(body.books[0].current_play_time, 12345)
    assert.equal(body.books[0].current_total_time, 50000)
    assert.equal(body.books[0].progress_rate, '0.2469')
  })

  await test('loadRemoteHistory surfaces auth expiry when both endpoints fail', async () => {
    resetRecommendIdentity()
    const { http } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/read_progress/list/v1/'), reply: () => result(200, '') },
      { match: (c) => c.url.includes('/reading/bookapi/read_history/list/v1/'), reply: () => result(200, JSON.stringify({ code: 1003 })) },
    ])
    await assert.rejects(() => loadRemoteHistory(http), /错误码 1003/)
  })

  console.log(`history-sync: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
