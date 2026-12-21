// Offline tests for the local watch-node store and resume selection.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'

import { installNodeHostCrypto } from './node-host-crypto'
import type { VideoDetail } from '../src/api/types'
import type { HttpFn, HttpResult } from '../src/protocol/types'
import { resetRecommendIdentity } from '../src/services/recommend'
import {
  WATCH_STORAGE_KEY,
  getLocalWatchRecord,
  normalizeWatchRecord,
  persistWatchRecord,
  pickResumeEpisode,
  resetWatchCaches,
  resolveResumePoint,
  saveWatchRecord,
} from '../src/services/watch-history'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
function fixture(name: string): string {
  return fs.readFileSync(path.join(here, 'fixtures', 'api', `${name}.json`), 'utf8')
}
const fixtures = {
  progress: fixture('history-progress'),
  multiDetail: fixture('multi-detail'),
}

const identity = {
  deviceID: '1234567890123456789',
  installID: '2234567890123456789',
  cdid: '11111111-2222-4333-8444-555555555555',
  egdi: 'egdi-test',
}

function result(status: number, body: string): HttpResult {
  return { status, body: Buffer.from(body), headers: {}, cookies: {}, location: '' }
}

function makeHttp(handlers: Array<(call: { url: string; method: string; body: string }) => HttpResult | null>) {
  const calls: Array<{ url: string; method: string; body: string }> = []
  const http: HttpFn = async (method, url, _headers = {}, body) => {
    const call = { url, method, body: body ? Buffer.from(body).toString('utf8') : '' }
    calls.push(call)
    if (url.includes('/service/2/device_register/')) {
      return result(
        200,
        JSON.stringify({
          device_id_str: identity.deviceID,
          install_id_str: identity.installID,
          klink_egdi: identity.egdi,
        }),
      )
    }
    if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
    for (const handler of handlers) {
      const reply = handler(call)
      if (reply) return reply
    }
    return result(404, '{}')
  }
  return { http, calls }
}

function installStorage() {
  const store = new Map<string, unknown>()
  ;(globalThis as any).window = {
    vbox: {
      storage: {
        async get(key: string) {
          return JSON.parse(JSON.stringify(store.get(key)))
        },
        async set(key: string, value: unknown) {
          store.set(key, JSON.parse(JSON.stringify(value)))
        },
        async remove(key: string) {
          store.delete(key)
        },
      },
    },
  }
  return store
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

const detail = {
  series: {
    id: '7719437243676363801',
    title: '重生后我成了首富',
    cover: 'https://p3-novel.byteimg.com/cover1.jpg',
    description: '',
    episodeCount: 60,
    badge: '',
    tags: [],
  },
  status: '',
  playCount: 0,
  followedCount: 0,
  createTime: 0,
  copyright: '',
  episodes: [
    { vid: '7698308076092279832', index: 1, title: '第1集', duration: 95, cover: '', commentCount: 0, diggCount: 0 },
    { vid: '7698308076092279833', index: 2, title: '第2集', duration: 88, cover: '', commentCount: 0, diggCount: 0 },
  ],
  celebrities: [],
  categories: [],
} as VideoDetail

async function main(): Promise<void> {
  await test('normalizes watch records and picks resume episodes', () => {
    const record = normalizeWatchRecord({
      seriesId: '7719437243676363801',
      seriesTitle: '重生后我成了首富',
      cover: 'https://p3-novel.byteimg.com/cover1.jpg',
      episodeId: '7698308076092279833',
      episodeIndex: 1,
      episodeCount: 60,
      positionMs: 12345,
      durationMs: 88000,
      updatedAt: 1766000000000,
    })
    assert.ok(record)
    assert.equal(record!.seriesId, '7719437243676363801')
    assert.equal(record!.episodeIndex, 1)
    assert.equal(normalizeWatchRecord({ seriesId: 'bad' }), null)
    assert.deepEqual(
      pickResumeEpisode(detail, { episodeVid: '7698308076092279833', episodeIndex: 0, positionSec: 12 }),
      { index: 1, startSec: 12 },
    )
    assert.deepEqual(
      pickResumeEpisode(detail, { episodeVid: 'missing', episodeIndex: 0, positionSec: 5 }),
      { index: 0, startSec: 5 },
    )
  })

  await test('persists local watch node and resolves local resume before cloud', async () => {
    const store = installStorage()
    resetWatchCaches()
    resetRecommendIdentity()
    const { http, calls } = makeHttp([])
    await saveWatchRecord({
      seriesId: '7719437243676363801',
      seriesTitle: '重生后我成了首富',
      cover: 'https://p3-novel.byteimg.com/cover1.jpg',
      episodeId: '7698308076092279833',
      episodeIndex: 1,
      episodeCount: 60,
      positionMs: 12345,
      durationMs: 88000,
      updatedAt: 1766000000000,
    })
    const stored = store.get(WATCH_STORAGE_KEY) as { version: number; records: Record<string, any> }
    assert.equal(stored.version, 1)
    assert.equal(stored.records['7719437243676363801'].episodeId, '7698308076092279833')
    resetWatchCaches()
    const local = await getLocalWatchRecord('7719437243676363801')
    assert.equal(local?.episodeIndex, 1)
    const resume = await resolveResumePoint(http, '7719437243676363801', true)
    assert.deepEqual(resume, {
      episodeVid: '7698308076092279833',
      episodeIndex: 1,
      positionSec: 12,
    })
    assert.equal(calls.length, 0)
  })

  await test('falls back to cloud history when no local node exists', async () => {
    installStorage()
    resetWatchCaches()
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      (call) =>
        call.url.includes('/reading/bookapi/read_progress/list/v1/')
          ? result(200, fixtures.progress)
          : null,
      (call) =>
        call.url.includes('/reading/bookapi/multi-detail/v1/')
          ? result(200, fixtures.multiDetail)
          : null,
    ])
    const resume = await resolveResumePoint(http, '7719437243676363801', true)
    assert.deepEqual(resume, {
      episodeVid: '7698308076092279832',
      episodeIndex: 1,
      positionSec: 12,
    })
    assert.ok(calls.some((call) => call.url.includes('/reading/bookapi/read_progress/list/v1/')))
    assert.equal(await resolveResumePoint(http, '7719437243676363801', false), null)
  })

  await test('persistWatchRecord stores local node and uploads cloud progress when logged in', async () => {
    const store = installStorage()
    resetWatchCaches()
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      (call) =>
        call.url.includes('/reading/bookapi/read_progress/upload/v1/') ? result(200, '{"code":0}') : null,
    ])
    persistWatchRecord(http, detail, 1, '7698308076092279833', 20, 88, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stored = store.get(WATCH_STORAGE_KEY) as { records: Record<string, any> }
    assert.equal(stored.records['7719437243676363801'].episodeIndex, 1)
    assert.equal(stored.records['7719437243676363801'].positionMs, 20000)
    assert.ok(calls.some((call) => call.url.includes('/reading/bookapi/read_progress/upload/v1/')))
  })

  delete (globalThis as any).window
  console.log(`watch-history: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
