// SPDX-License-Identifier: GPL-3.0-only
// Signed recommendation feed request profile ported from hongguo-android
// AppSource.signRecommendation + GuessFeed signed form (GPL-3.0-only).
import { Buffer, base64Encode, le32, randomBytes, type RandomSource } from './crypto'
import { query as identityBaseQuery, type OfficialIdentity } from './official-playback'
import { sign } from './passport-sign'

export const RECOMMEND_VERSION_CODE = '74332'
export const RECOMMEND_VERSION_NAME = '7.4.3.32'
export const RECOMMEND_UA =
  'com.phoenix.read/74332 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)'
export const RECOMMEND_UNSIGNED_UA =
  'com.dragon.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C)'

export interface SignedRecommendRequest {
  url: string
  headers: Record<string, string>
}

/**
 * Build the signed home-feed request for a recommendation identity.
 *
 * - Identity profile fields (74332 / 7.4.3.32) win over conflicting feed params,
 *   matching AppSource.signRecommendation's "put if absent" merge.
 * - `_rticket` is re-chosen by the signer so the branch gate is always valid.
 * - PureSign profile headers: x-gorgon / x-khronos / x-ladon / x-argus / x-helios / x-medusa.
 */
export function signRecommendation(
  base: string,
  identity: OfficialIdentity,
  params: Record<string, string>,
  stamp: number,
  random: RandomSource = randomBytes,
): SignedRecommendRequest {
  return buildSignedRequest(base, identity, params, Buffer.alloc(0), stamp, random)
}

/**
 * Generic signed App request (search / detail / other business endpoints).
 * Uses the same registered identity profile and PureSign headers as the
 * official App client; POST bodies additionally carry X-SS-STUB/Content-Type.
 */
export function signAppRequest(
  base: string,
  identity: OfficialIdentity,
  params: Record<string, string | number | undefined | null>,
  body: Uint8Array | string = '',
  stamp = Date.now(),
  random: RandomSource = randomBytes,
): SignedRecommendRequest {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body
  return buildSignedRequest(base, identity, params, bytes, stamp, random)
}

function buildSignedRequest(
  base: string,
  identity: OfficialIdentity,
  params: Record<string, string | number | undefined | null>,
  bodyBytes: Uint8Array,
  stamp: number,
  random: RandomSource,
): SignedRecommendRequest {
  const values: Record<string, string | number | undefined> = {}
  const baseQuery = identityBaseQuery(identity)
  for (const [key, value] of Object.entries(baseQuery)) values[key] = value
  values.cdid = identity.cdid
  for (const [key, value] of Object.entries(params)) {
    if (key === '_rticket') continue
    if (!(key in values) && value !== undefined && value !== null && value !== '') {
      values[key] = value
    }
  }
  delete values._rticket
  values.pv_player = RECOMMEND_VERSION_CODE

  const signed = sign(
    values,
    bodyBytes,
    stamp,
    identity.deviceID,
    RECOMMEND_VERSION_NAME,
    random,
  )
  const ts = Math.floor(stamp / 1000) >>> 0
  const be = Buffer.alloc(4)
  be.writeUInt32BE(ts, 0)
  const headers: Record<string, string> = {
    ...signed.headers,
    'X-Ladon': base64Encode(be),
    'X-Argus': base64Encode(le32(ts)),
    'User-Agent': RECOMMEND_UA,
    Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'sdk-version': '2',
    'x-xs-from-web': '0',
  }
  if (bodyBytes.length > 0) headers['Content-Type'] = 'application/json; charset=utf-8'
  return { url: `${base}?${signed.query}`, headers }
}
