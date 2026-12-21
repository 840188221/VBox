// Offline tests for account profile/stats, favorites, likes and mutations.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'

import { installNodeHostCrypto } from './node-host-crypto'
import {
  isAuthExpiredError,
  loadFavoriteIds,
  loadFavorites,
  loadLikes,
  loadProfile,
  loadStats,
  setFavorite,
  setSeriesLike,
} from '../src/services/account'
import { resetRecommendIdentity } from '../src/services/recommend'
import type { HttpFn, HttpResult } from '../src/protocol/types'

installNodeHostCrypto()

const here = path.dirname(fileURLToPath(import.meta.url))
function fixture(name: string): string {
  return fs.readFileSync(path.join(here, 'fixtures', 'api', `${name}.json`), 'utf8')
}
const fixtures = {
  profile: fixture('profile-app'),
  website: fixture('profile-website'),
  stats: fixture('stats'),
  favoritesLight: fixture('favorites-light'),
  favoritesInfo: fixture('favorites-info'),
  multiDetail: fixture('multi-detail'),
  likes: fixture('likes'),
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

function queryOf(url: string): Record<string, string> {
  const out: Record<string, string> = {}
  const parsed = new URL(url)
  parsed.searchParams.forEach((value, key) => {
    out[key] = value
  })
  return out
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
  await test('loadProfile signs the App request and parses profile / stats', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/user/info/v1/'), reply: () => result(200, fixtures.profile) },
      { match: (c) => c.url.includes('/reading/user/basic_info/get/v1/'), reply: () => result(200, fixtures.stats) },
    ])
    const profile = await loadProfile(http, 1_766_000_000_000)
    assert.equal(profile.id, '1234567890123456789')
    assert.equal(profile.nickname, '红果用户甲')
    assert.equal(profile.avatarUrl, 'https://p3-novel.byteimg.com/avatar.jpg')
    const stats = await loadStats(http, 1_766_000_100_000)
    assert.deepEqual(stats, {
      follows: 12,
      fans: 34,
      likes: 56,
      signature: '这个人很懒，什么都没有留下',
    })
    const appCalls = calls.filter((c) => c.url.includes('api5-normal-sinfonlinea.fqnovel.com/reading/user/'))
    assert.equal(appCalls.length, 2)
    for (const call of appCalls) {
      assert.equal(call.method, 'GET')
      assert.ok(call.headers['X-Medusa'])
      assert.ok(call.headers['X-Gorgon'])
      assert.equal(call.headers['User-Agent'].includes('com.phoenix.read/74332'), true)
      const q = queryOf(call.url)
      assert.equal(q.device_id, identity.deviceID)
      assert.equal(q.iid, identity.installID)
      assert.equal(q.version_code, '74332')
    }
  })

  await test('loadProfile falls back to the website profile endpoint', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/user/info/v1/'), reply: () => result(200, JSON.stringify({ code: 1003, message: 'login required' })) },
      { match: (c) => c.url.includes('hongguoduanju.com/passport/account/info/v2/'), reply: () => result(200, fixtures.website) },
    ])
    const profile = await loadProfile(http)
    assert.equal(profile.id, '')
    assert.equal(profile.nickname, '网站昵称')
    assert.equal(profile.avatarUrl, 'https://p3-novel.byteimg.com/avatar.jpg')
    const webCall = calls.find((c) => c.url.includes('hongguoduanju.com/passport/account/info/v2/'))
    assert.ok(webCall)
    assert.equal(webCall!.headers['X-Medusa'], undefined)
    assert.equal(webCall!.headers['Referer'], 'https://hongguoduanju.com/')
    assert.equal(queryOf(webCall!.url).aid, '513755')
  })

  await test('loadFavorites parses rich lists and enriches light rows via multi-detail', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/bookshelf/video/list/v1/'), reply: () => result(200, fixtures.favoritesLight) },
      { match: (c) => c.url.includes('/reading/bookapi/multi-detail/v1/'), reply: () => result(200, fixtures.multiDetail) },
    ])
    const favorites = await loadFavorites(http, 1_766_000_000_000)
    assert.equal(favorites.length, 2)
    assert.equal(favorites[0].id, '7719437243676363801')
    assert.equal(favorites[0].title, '重生后我成了首富')
    assert.equal(favorites[0].description, '剧情简介')
    assert.equal(favorites[0].episodeCount, 60)
    assert.equal(favorites[1].cover, 'https://p6-novel.byteimg.com/cover2.jpg')
    const detailCall = calls.find((c) => c.url.includes('/reading/bookapi/multi-detail/v1/'))
    assert.ok(detailCall)
    assert.equal(queryOf(detailCall!.url).book_id, '7719437243676363801,7720137581140118552')
    assert.ok(detailCall!.headers['X-Medusa'])

    const ids = await loadFavoriteIds(http)
    assert.deepEqual(Array.from(ids), ['7719437243676363801', '7720137581140118552'])
  })

  await test('loadLikes parses pages and preserves offset query', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/ugc/action/mget/v1/'), reply: () => result(200, fixtures.likes) },
    ])
    const page = await loadLikes(http, 50, 20, 1_766_000_000_000)
    assert.equal(page.items.length, 2)
    assert.equal(page.items[0].id, '7719437243676363801')
    assert.equal(page.items[0].likedAt, 1766000000000)
    assert.equal(page.items[1].id, '7720137581140118552')
    assert.equal(page.hasMore, true)
    assert.equal(page.nextOffset, 50)
    const call = calls.find((c) => c.url.includes('/reading/ugc/action/mget/v1/'))
    assert.ok(call)
    assert.equal(call!.method, 'GET')
    assert.ok(call!.headers['X-Medusa'])
    const q = queryOf(call!.url)
    assert.equal(q.offset, '50')
    assert.equal(q.count, '20')
    assert.equal(q.object_type_list, '6,15,10')
    assert.equal(q.action_type, '3')
  })

  await test('setFavorite / setSeriesLike sign POST bodies and detect auth expiry', async () => {
    resetRecommendIdentity()
    const { http, calls } = makeHttp([
      { match: (c) => c.url.includes('/reading/bookapi/bookshelf/video/update/v'), reply: () => result(200, JSON.stringify({ code: 0 })) },
      { match: (c) => c.url.includes('/novel/articleapi/do_action/v1/'), reply: () => result(200, JSON.stringify({ code: 0 })) },
    ])
    await setFavorite(http, '7719437243676363801', true, 1_766_000_000_000)
    await setSeriesLike(http, { seriesId: '7719437243676363801', videoId: '7698308076092279832', liked: false }, 1_766_000_100_000)
    const favCall = calls.find((c) => c.url.includes('/reading/bookapi/bookshelf/video/update/v'))
    const likeCall = calls.find((c) => c.url.includes('/novel/articleapi/do_action/v1/'))
    assert.ok(favCall && likeCall)
    for (const call of [favCall!, likeCall!]) {
      assert.equal(call.method, 'POST')
      assert.ok(call.headers['X-Medusa'])
      assert.ok(call.headers['X-SS-STUB'])
      assert.equal(call.headers['Content-Type'], 'application/json; charset=utf-8')
    }
    const favBody = JSON.parse(favCall!.body)
    assert.equal(favBody.update_bookshelf_video_list[0].book_id, '7719437243676363801')
    assert.equal(favBody.update_bookshelf_video_list[0].video_shelf_operate_type, 0)
    const likeBody = JSON.parse(likeCall!.body)
    assert.equal(likeBody.action_type, 4)
    assert.equal(likeBody.video_id, '7698308076092279832')

    const { http: expiredHttp } = makeHttp([
      { match: (c) => c.url.includes('/reading/user/info/v1/'), reply: () => result(200, JSON.stringify({ code: 1003 })) },
      { match: (c) => c.url.includes('hongguoduanju.com'), reply: () => result(404, '') },
    ])
    resetRecommendIdentity()
    await assert.rejects(
      () => loadProfile(expiredHttp),
      (error: unknown) => isAuthExpiredError(error) === true,
    )
    assert.equal(isAuthExpiredError({ businessCode: '103006' }), true)
    assert.equal(isAuthExpiredError(new Error('登录已过期')), true)
    assert.equal(isAuthExpiredError(new Error('network')), false)
  })

  console.log(`account: ${passed} tests passed`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
