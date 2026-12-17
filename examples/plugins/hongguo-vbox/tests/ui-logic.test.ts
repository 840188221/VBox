import assert from 'node:assert/strict'
import { Buffer } from 'buffer'
import {
  DEFAULT_PREFS,
  MAX_HISTORY,
  STORAGE_KEY,
  emptyState,
  parseStoredState,
  removeHistory,
  summarizeOptions,
  upsertHistory,
  type HistoryItem,
} from '../src/history'
import { clampTimeout, createVboxHttp, mapHostFailure, sanitizeHeaders } from '../src/vbox-client'
import type { PlaybackOption } from '../src/protocol/types'
import { installNodeHostCrypto } from './node-host-crypto'

installNodeHostCrypto()

function makeItem(vid: string, at: number): HistoryItem {
  return {
    vid,
    contentType: '1004',
    codecMode: 'default',
    at,
    count: 2,
    summary: '1080P / 720P',
  }
}

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok  ${name}`))
}

async function main(): Promise<void> {
  console.log('history state')
  await test('parseStoredState accepts valid v1 state and sanitizes entries', () => {
    const parsed = parseStoredState({
      version: 1,
      history: [
        { vid: '123', contentType: '1004', codecMode: 'auto', at: 1700000000000, count: 3, summary: '1080P\n/ 720P' },
        { vid: 'bad-id', at: 1 },
        { vid: '456', contentType: 'x', codecMode: 'weird', at: -5, count: -1, summary: 'a'.repeat(120) },
        { vid: '123', at: 2 },
      ],
      prefs: { codecMode: 'software', contentType: '2000' },
    })
    assert.equal(parsed.history.length, 2)
    assert.equal(parsed.history[0].vid, '123')
    assert.equal(parsed.history[0].summary, '1080P / 720P')
    assert.equal(parsed.history[1].contentType, DEFAULT_PREFS.contentType)
    assert.equal(parsed.history[1].codecMode, DEFAULT_PREFS.codecMode)
    assert.equal(parsed.history[1].at, 0)
    assert.equal(parsed.history[1].summary.length, 80)
    assert.deepEqual(parsed.prefs, { codecMode: 'software', contentType: '2000' })
  })

  await test('parseStoredState rejects wrong versions and non-objects', () => {
    assert.deepEqual(parseStoredState(undefined), emptyState())
    assert.deepEqual(parseStoredState('x'), emptyState())
    assert.deepEqual(parseStoredState({ version: 2, history: [makeItem('1', 1)] }), emptyState())
  })

  await test('upsert / remove / trim keep newest unique entries within limit', () => {
    let list: HistoryItem[] = []
    for (let i = 0; i < MAX_HISTORY + 5; i++) list = upsertHistory(list, makeItem(String(1000 + i), i + 1))
    assert.equal(list.length, MAX_HISTORY)
    assert.equal(list[0].vid, String(1000 + MAX_HISTORY + 4))
    assert.equal(list[list.length - 1].vid, '1005')
    list = upsertHistory(list, makeItem('1007', 999))
    assert.equal(list.filter((item) => item.vid === '1007').length, 1)
    assert.equal(list[0].vid, '1007')
    assert.equal(removeHistory(list, '1007').some((item) => item.vid === '1007'), false)
    assert.equal(STORAGE_KEY, 'hongguo.state.v1')
  })

  await test('summarizeOptions collects unique quality labels', () => {
    const options: PlaybackOption[] = [
      { URL: 'https://a/1.mp4', Key: null, Codec: 'h264', Width: 1920, Height: 1080, Quality: '1080P', Duration: 70 },
      { URL: 'https://a/2.mp4', Key: 'k', Codec: 'h265', Width: 1280, Height: 720, Quality: '', Duration: 70 },
      { URL: 'https://a/3.mp4', Key: null, Codec: 'h264', Width: 1920, Height: 1080, Quality: '1080P', Duration: 70 },
    ]
    assert.equal(summarizeOptions(options), '1080P / 720P')
    assert.equal(summarizeOptions([]), '')
  })

  console.log('vbox adapter')
  await test('sanitizeHeaders strips forbidden headers and preserves protocol headers', () => {
    const out = sanitizeHeaders({
      Host: 'evil',
      cookie: 'a=b',
      'Content-Length': '10',
      Connection: 'keep-alive',
      'Proxy-Authorization': 'x',
      'Transfer-Encoding': 'chunked',
      Upgrade: 'h2c',
      'User-Agent': 'ua',
      'x-ss-stub': 'abc',
      'Content-Encoding': 'gzip',
    })
    assert.deepEqual(out, { 'User-Agent': 'ua', 'x-ss-stub': 'abc', 'Content-Encoding': 'gzip' })
    assert.equal(Object.keys(sanitizeHeaders(undefined)).length, 0)
  })

  await test('clampTimeout stays inside host bounds', () => {
    assert.equal(clampTimeout(undefined), 12000)
    assert.equal(clampTimeout(1), 100)
    assert.equal(clampTimeout(999999), 60000)
    assert.equal(clampTimeout(4321), 4321)
  })

  await test('mapHostFailure maps timeout / permission / network errors', () => {
    assert.equal(mapHostFailure({ code: 'E_TIMEOUT', message: 'timeout' }, 'network').code, 'UPSTREAM_TIMEOUT')
    assert.equal(mapHostFailure(new Error('request timed out')).code, 'UPSTREAM_TIMEOUT')
    assert.equal(mapHostFailure({ code: 'E_NOT_ALLOWED' }).code, 'E_NOT_ALLOWED')
    assert.equal(mapHostFailure({ code: 'E_PERMISSION_DENIED' }).code, 'E_PERMISSION_DENIED')
    assert.equal(mapHostFailure({ code: 'E_NETWORK', message: 'boom' }).code, 'RESOLVER_SCRIPT_FAILED')
    assert.equal(mapHostFailure({ code: 'E_INTERNAL' }).code, 'RESOLVER_SCRIPT_FAILED')
  })

  await test('createVboxHttp converts bytes, lowercases headers and strips forbidden headers', async () => {
    const sent: VBoxRequest[] = []
    const fake = {
      net: {
        request: async (req: VBoxRequest) => {
          sent.push(req)
          return {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'application/json', 'Retry-After': '5', 'Set-Cookie': 'ignored=1' },
            data: new TextEncoder().encode('hello').buffer as ArrayBuffer,
            url: req.url,
          }
        },
      },
    } as unknown as VBoxSdk
    const http = createVboxHttp(fake)
    const res = await http(
      'post',
      'https://api5-normal-sinfonlineb.fqnovel.com/x',
      { Cookie: 'nope', Host: 'nope', 'User-Agent': 'ua' },
      Buffer.from('body'),
      5000,
    )
    assert.equal(sent.length, 1)
    assert.equal(sent[0].method, 'POST')
    assert.equal(sent[0].responseType, 'bytes')
    assert.equal(sent[0].timeoutMs, 5000)
    assert.deepEqual(sent[0].headers, { 'User-Agent': 'ua' })
    assert.ok(sent[0].body instanceof Uint8Array)
    assert.equal(res.status, 200)
    assert.equal(res.body.toString('utf8'), 'hello')
    assert.equal(res.headers['content-type'], 'application/json')
    assert.equal(res.headers['set-cookie'], undefined)
    assert.equal(res.retry_after, 5)
  })

  await test('createVboxHttp propagates mapped host failures', async () => {
    const fake = {
      net: {
        request: async () => {
          const error = new Error('blocked') as Error & { code: string }
          error.code = 'E_NOT_ALLOWED'
          throw error
        },
      },
    } as unknown as VBoxSdk
    const http = createVboxHttp(fake)
    await assert.rejects(() => http('GET', 'https://evil.example/', {}), (error: unknown) => {
      return (error as { code?: string }).code === 'E_NOT_ALLOWED'
    })
    const fakeTimeout = {
      net: {
        request: async () => {
          const error = new Error('timed out') as Error & { code: string }
          error.code = 'E_TIMEOUT'
          throw error
        },
      },
    } as unknown as VBoxSdk
    await assert.rejects(() => createVboxHttp(fakeTimeout)('GET', 'https://a.example/', {}), (error: unknown) => {
      return (error as { code?: string }).code === 'UPSTREAM_TIMEOUT'
    })
  })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
