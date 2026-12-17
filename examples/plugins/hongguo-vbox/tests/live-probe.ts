// Opt-in live probe (NOT part of `npm test`). Requires network access.
// Usage: npx tsx tests/live-probe.ts <videoId> [codec_mode] [content_type]
// Demonstrates the same protocol code against Node https; the plugin itself
// only calls vbox.net.request.
import https from 'node:https'
import { Buffer } from 'buffer'
import { createResolver } from '../src/protocol/resolver'
import type { HttpFn } from '../src/protocol/types'
import { installNodeHostCrypto } from './node-host-crypto'

installNodeHostCrypto()

const http: HttpFn = (method, url, headers, body, timeoutMs) => {
  return new Promise((resolve, reject) => {
    const attempt = (target: string, hops: number): void => {
      const u = new URL(target)
      const req = https.request(
        u,
        { method, headers: { ...headers, 'Accept-Encoding': 'identity' }, timeout: timeoutMs || 15000 },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const out = Buffer.concat(chunks)
            const status = res.statusCode || 0
            const location = typeof res.headers.location === 'string' ? res.headers.location : ''
            if ([301, 302, 303, 307, 308].includes(status) && location && hops < 5) {
              attempt(new URL(location, target).toString(), hops + 1)
              return
            }
            const flat: Record<string, string> = {}
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') flat[k.toLowerCase()] = v
              else if (Array.isArray(v)) flat[k.toLowerCase()] = v.join(', ')
            }
            resolve({ status, body: out, headers: flat, cookies: {}, location })
          })
        },
      )
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', reject)
      if (body && body.length && method !== 'GET') req.write(Buffer.from(body))
      req.end()
    }
    attempt(url, 0)
  })
}

async function main(): Promise<void> {
  const vid = process.argv[2] || '7698308076092279832'
  const codecMode = process.argv[3] || 'default'
  const contentType = process.argv[4] || '1004'
  const resolver = createResolver(http)
  const started = Date.now()
  const result = await resolver.resolve({ vid, codec_mode: codecMode, content_type: contentType })
  console.log('elapsed', Date.now() - started, 'ms')
  if ('options' in result) {
    console.log('options', result.options.length)
    for (const o of result.options) {
      console.log(
        JSON.stringify({
          Quality: o.Quality,
          Codec: o.Codec,
          Width: o.Width,
          Height: o.Height,
          Duration: o.Duration,
          Key: o.Key ? o.Key.slice(0, 8) + '…' : null,
          Host: new URL(o.URL).host,
          Path: new URL(o.URL).pathname,
        }),
      )
    }
  } else {
    console.log('error', result)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
