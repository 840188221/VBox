// Offline tests for signed recommendation requests and the feed orchestration
// service. Uses the Node host-crypto provider and mock HttpFn (no live network).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'

import { installNodeHostCrypto } from './node-host-crypto'
import {
  createFeedState,
  loadFeedEntry,
  loadFeedMore,
  resetRecommendIdentity,
} from '../src/services/recommend'
import {
  RECOMMEND_UA,
  RECOMMEND_UNSIGNED_UA,
  signRecommendation,
} from '../src/protocol/recommend-sign'
import type { HttpFn, HttpResult } from '../src/protocol/types'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
const feedText = fs.readFileSync(path.join(here, 'fixtures', 'api', 'feed.json'), 'utf8')
const cellText = fs.readFileSync(path.join(here, 'fixtures', 'api', 'feed-cell.json'), 'utf8')

const identity = {
  deviceID: '1234567890123456789',
  installID: '2234567890123456789',
  cdid: '11111111-2222-4333-8444-555555555555',
  egdi: 'egdi-test',
}

function deterministicRandom(initial: number) {
  let state = initial
  return (n: number): Buffer => {
    const b = Buffer.alloc(n)
    for (let i = 0; i < n; i++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      b[i] = (state >>> 16) & 255
    }
    return b
  }
}

function result(status: number, body: string): HttpResult {
  return {
    status,
    body: Buffer.from(body),
    headers: {},
    cookies: {},
    location: '',
  }
}

interface Recorded {
  method: string
  url: string
  headers: Record<string, string>
  body: string
}

function signedHelp(method: string, url: string, headers: Record<string, string>): boolean {
  return method === 'GET' && !!headers['X-Medusa'] && !!headers['X-Khronos'] && !!headers['X-Gorgon']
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

async function main(): Promise<void> {
  await test('signRecommendation produces PureSign headers and sorted query', () => {
    const stamp = 1_766_000_000_123
    const signed = signRecommendation(
      'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/bookmall/tab/v',
      identity,
      {
        ...( { _rticket: '1', tab_type: '16', client_template: '7', offset: '0', version_code: '73532' } ),
      },
      stamp,
      deterministicRandom(7),
    )
    assert.ok(signed.url.startsWith('https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/bookmall/tab/v?'))
    const q = queryOf(signed.url)
    assert.equal(q.tab_type, '16')
    assert.equal(q.client_template, '7')
    assert.equal(q.iid, identity.installID)
    assert.equal(q.device_id, identity.deviceID)
    assert.equal(q.cdid, identity.cdid)
    assert.equal(q.klink_egdi, identity.egdi)
    // Identity profile must not be overwritten by lower-version feed params.
    assert.equal(q.version_code, '74332')
    assert.equal(q.version_name, '7.4.3.32')
    assert.equal(q.pv_player, '74332')
    assert.ok(q._rticket && Number(q._rticket) >= stamp)
    const ts = Math.floor(stamp / 1000)
    for (const name of ['X-Gorgon', 'X-Khronos', 'X-Ladon', 'X-Argus', 'X-Helios', 'X-Medusa', 'X-SS-Req-Ticket']) {
      assert.ok(signed.headers[name], `missing header ${name}`)
    }
    assert.equal(signed.headers['X-Khronos'], String(ts))
    assert.equal(signed.headers['X-SS-Req-Ticket'], q._rticket)
    assert.equal(signed.headers['User-Agent'], RECOMMEND_UA)
    assert.equal(signed.headers['sdk-version'], '2')
    assert.equal(signed.headers['x-xs-from-web'], '0')
    const ladon = Buffer.from(signed.headers['X-Ladon'], 'base64')
    const argus = Buffer.from(signed.headers['X-Argus'], 'base64')
    assert.equal(ladon.readUInt32BE(0), ts >>> 0)
    assert.equal(argus.readUInt32LE(0), ts >>> 0)
    assert.equal(signed.headers['X-SS-STUB'], undefined)
  })

  await test('feed service registers identity, requests signed entry and maps state', async () => {
    resetRecommendIdentity()
    const calls: Recorded[] = []
    const http: HttpFn = async (method, url, headers, body) => {
      const textBody = body ? Buffer.from(body).toString('utf8') : ''
      calls.push({ method, url, headers: { ...headers }, body: textBody })
      if (url.includes('/service/2/device_register/')) {
        return result(200, JSON.stringify({ device_id_str: identity.deviceID, install_id_str: identity.installID, klink_egdi: identity.egdi }))
      }
      if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
      if (url.includes('/reading/bookapi/bookmall/tab/v')) return result(200, feedText)
      return result(404, '{}')
    }
    const fixedNow = 1_766_000_000_000
    const loaded = await loadFeedEntry(http, '16', undefined, fixedNow)
    assert.equal(loaded.state.unsigned, false)
    assert.equal(loaded.state.pageCount, 1)
    assert.equal(loaded.state.sessionId, 'sess-feed-001')
    assert.equal(loaded.state.flow?.cellId, '9007199254740993123')
    assert.equal(loaded.state.offset, 0)
    assert.equal(loaded.page.items.length, 2)
    assert.equal(loaded.page.hasMore, true)
    assert.equal(loaded.page.nextOffset, null)
    const feedCall = calls.find((c) => c.url.includes('/reading/bookapi/bookmall/tab/v'))
    assert.ok(feedCall && signedHelp(feedCall.method, feedCall.url, feedCall.headers))
    const q = queryOf(feedCall!.url)
    assert.equal(q.tab_type, '16')
    assert.equal(q.session_uuid, loaded.state.sessionUuid)
    assert.equal(q.iid, identity.installID)
    assert.equal(q.version_code, '74332')
    const signedHost = new URL(feedCall!.url).host
    assert.equal(loaded.state.host, `https://${signedHost}`)
  })

  await test('loadFeedMore uses signed cell continuation and enforces page cap', async () => {
    resetRecommendIdentity()
    const calls: Recorded[] = []
    const http: HttpFn = async (method, url, headers) => {
      calls.push({ method, url, headers: { ...headers }, body: '' })
      if (url.includes('/service/2/device_register/')) {
        return result(200, JSON.stringify({ device_id_str: identity.deviceID, install_id_str: identity.installID, klink_egdi: identity.egdi }))
      }
      if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
      if (url.includes('/reading/bookapi/bookmall/tab/v')) return result(200, feedText)
      if (url.includes('/reading/bookapi/bookmall/cell/change/v')) {
        return result(200, cellText.replace('"cell_view": {', '"next_offset": 42, "cell_view": {'))
      }
      return result(404, '{}')
    }
    const loaded = await loadFeedEntry(http, '16', undefined, 1_766_000_000_000)
    const more = await loadFeedMore(http, '16', loaded.state, 1_766_000_100_000)
    const cellCall = calls.find((c) => c.url.includes('/bookmall/cell/change/v'))
    assert.ok(cellCall && signedHelp(cellCall.method, cellCall.url, cellCall.headers))
    const q = queryOf(cellCall!.url)
    assert.equal(q.cell_id, '9007199254740993123')
    assert.equal(q.plan_id, '1234567890123456789')
    assert.equal(q.version_tag, 'ft_v1_abc')
    assert.equal(q.client_template, '7')
    assert.equal(q.change_type, '0')
    assert.equal(q.client_req_type, '2')
    assert.equal(more.page.items.length, 1)
    assert.equal(more.page.items[0].id, '7719756167643155480')
    assert.equal(more.state.pageCount, 2)
    assert.equal(more.state.offset, 42)
    assert.equal(more.state.flow?.cellId, '9007199254740993123')
    assert.equal(more.page.hasMore, true)
  })

  await test('code 110 switches the round to unsigned requests', async () => {
    resetRecommendIdentity()
    const calls: Recorded[] = []
    const http: HttpFn = async (method, url, headers) => {
      calls.push({ method, url, headers: { ...headers }, body: '' })
      if (url.includes('/service/2/device_register/')) {
        return result(200, JSON.stringify({ device_id_str: identity.deviceID, install_id_str: identity.installID, klink_egdi: identity.egdi }))
      }
      if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
      if (url.includes('/reading/bookapi/bookmall/tab/v')) {
        if (headers['X-Medusa']) return result(200, JSON.stringify({ code: 110, message: 'refused' }))
        return result(200, feedText)
      }
      return result(404, '{}')
    }
    const loaded = await loadFeedEntry(http, '16', undefined, 1_766_000_000_000)
    assert.equal(loaded.state.unsigned, true)
    assert.equal(loaded.page.items.length, 2)
    const feedCalls = calls.filter((c) => c.url.includes('/reading/bookapi/bookmall/tab/v'))
    assert.equal(feedCalls.length, 2)
    assert.ok(feedCalls[0].headers['X-Medusa'])
    const unsigned = feedCalls[1]
    assert.equal(unsigned.headers['X-Medusa'], undefined)
    assert.equal(unsigned.headers['User-Agent'], RECOMMEND_UNSIGNED_UA)
    assert.equal(queryOf(unsigned.url).tab_type, '16')
  })

  await test('empty signed responses rotate hosts then fall back to unsigned', async () => {
    resetRecommendIdentity()
    const calls: Recorded[] = []
    const http: HttpFn = async (method, url, headers) => {
      calls.push({ method, url, headers: { ...headers }, body: '' })
      if (url.includes('/service/2/device_register/')) {
        return result(200, JSON.stringify({ device_id_str: identity.deviceID, install_id_str: identity.installID }))
      }
      if (url.includes('/service/2/app_alert_check/')) return result(200, '{}')
      if (url.includes('/reading/bookapi/bookmall/tab/v')) {
        if (headers['X-Medusa']) return result(200, '')
        return result(200, feedText)
      }
      return result(404, '{}')
    }
    const loaded = await loadFeedEntry(http, '16', undefined, 1_766_000_000_000)
    assert.equal(loaded.state.unsigned, true)
    assert.equal(loaded.page.items.length, 2)
    const signedCalls = calls.filter((c) => c.url.includes('/bookmall/tab/v') && c.headers['X-Medusa'])
    assert.equal(signedCalls.length, 3)
    assert.equal(new Set(signedCalls.map((c) => new URL(c.url).host)).size, 3)
    const unsignedCalls = calls.filter((c) => c.url.includes('/bookmall/tab/v') && !c.headers['X-Medusa'])
    assert.equal(unsignedCalls.length, 1)
  })

  await test('all empty responses produce a friendly error and identity failure falls back', async () => {
    resetRecommendIdentity()
    const http: HttpFn = async (method, url) => {
      if (url.includes('/service/2/device_register/')) throw new Error('register failed')
      return result(200, '')
    }
    await assert.rejects(() => loadFeedEntry(http, '16', undefined, 1_766_000_000_000), /推荐接口暂无数据/)
    // Without a usable identity the unsigned form is attempted directly (and still fails here).
    resetRecommendIdentity()
    let unsignedSeen = false
    const http2: HttpFn = async (method, url, headers) => {
      if (url.includes('/service/2/device_register/')) throw new Error('register failed')
      if (url.includes('/bookmall/tab/v') && !headers['X-Medusa']) unsignedSeen = true
      return result(200, '')
    }
    await assert.rejects(() => loadFeedEntry(http2, '16', undefined, 1_766_000_000_000), /推荐接口暂无数据/)
    assert.equal(unsignedSeen, true)
    assert.equal(createFeedState().unsigned, false)
  })

  console.log(`recommend: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
