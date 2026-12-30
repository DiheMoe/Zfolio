import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import pino from 'pino'
import type { Route } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { INLINE_ASSET_ORIGIN, MarkdownPipeline } from '../src/markdown/parser.js'
import { AssetStore } from '../src/renderer/assets.js'
import { RenderCache } from '../src/renderer/cache.js'
import { RenderEngine } from '../src/renderer/engine.js'
import { FontRegistry } from '../src/renderer/fonts.js'
import { createRemoteImageCache, createRouteHandler } from '../src/renderer/network.js'
import { BrowserPool } from '../src/renderer/pool.js'
import { createHttpServer } from '../src/server/http.js'
import { VIRTUAL_ASSET_ORIGIN } from '../src/template/composer.js'
import { TemplateRegistry } from '../src/template/loader.js'
import { testPoolOptions } from './helpers/chromium.js'

const API_KEY = 'test-secret'
const RENDER_TIMEOUT_MS = 8000

// 与 main.ts 一致：没有自定义字体目录时也会传入 FontRegistry。
const assets = new AssetStore(new FontRegistry())
const templates = new TemplateRegistry(resolve(process.cwd(), 'templates'))
const highlighter = new CodeHighlighter()
const pool = new BrowserPool(testPoolOptions({ renderTimeoutMs: RENDER_TIMEOUT_MS }), assets)
const engine = new RenderEngine({
  templates,
  markdown: new MarkdownPipeline(highlighter),
  highlighter,
  pool,
  cache: new RenderCache({ maxEntries: 0, maxBytes: 0, ttlMs: 0 }),
  opts: { locale: 'zh-CN', maxSingleHeight: 16_000 },
})

let app: Awaited<ReturnType<typeof createHttpServer>>
let port = 0

beforeAll(async () => {
  await pool.warmup()
  app = await createHttpServer({
    engine,
    templates,
    logger: pino({ level: 'silent' }),
    version: 'test',
    enableDocs: true,
    apiKey: API_KEY,
  })
  await app.listen({ host: '127.0.0.1', port: 0 })
  port = (app.server.address() as AddressInfo).port
})

afterAll(async () => {
  await app.close()
  await pool.shutdown()
  highlighter.dispose()
})

/** 走真实套接字，保证请求行原样到达服务端；app.inject 会先规范化 URL。 */
function send(path: string, opts: { key?: string; method?: string; body?: object } = {}) {
  return new Promise<number>((resolveStatus, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: opts.method ?? (opts.body ? 'POST' : 'GET'),
        headers: {
          ...(opts.body ? { 'content-type': 'application/json' } : {}),
          ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}),
        },
      },
      (res) => {
        res.resume()
        res.once('end', () => resolveStatus(res.statusCode ?? 0))
      },
    )
    req.once('error', reject)
    req.end(opts.body ? JSON.stringify(opts.body) : undefined)
  })
}

describe('API key enforcement', () => {
  const targets = [
    '/v1/palettes',
    '/%761/palettes',
    '/v%31/palettes',
    '/%76%31/palettes',
    '/v1/%70alettes',
    '/v1/palettes?x=1',
    'http://example.test/v1/palettes',
    'http://example.test/%761/palettes',
  ]

  for (const target of targets) {
    it(`requires the key for ${target}`, async () => {
      expect(await send(target)).toBe(401)
      expect(await send(target, { key: 'wrong' })).toBe(401)
      expect(await send(target, { key: API_KEY })).toBe(200)
    })
  }

  it('protects render endpoints and HEAD requests reached through encoded paths', async () => {
    for (const path of ['/%761/render', '/%761/code', '/%761/html']) {
      expect(await send(path, { body: {} }), path).toBe(401)
    }
    expect(await send('/%761/palettes', { method: 'HEAD' })).toBe(401)
  })

  it('still hides unknown /v1/ paths and leaves public endpoints open', async () => {
    expect(await send('/v1/unknown')).toBe(401)
    expect(await send('/openapi.json')).toBe(200)
    expect(await send('/docs/')).toBe(200)
  })
})

describe('hostile asset references', () => {
  const unhandled: unknown[] = []
  const record = (reason: unknown) => unhandled.push(reason)

  beforeEach(() => {
    unhandled.length = 0
    process.on('unhandledRejection', record)
  })
  afterEach(() => {
    process.off('unhandledRejection', record)
  })

  const urls = [
    `${INLINE_ASSET_ORIGIN}constructor`,
    `${INLINE_ASSET_ORIGIN}toString`,
    `${INLINE_ASSET_ORIGIN}__proto__`,
    `${INLINE_ASSET_ORIGIN}%zz`,
    `${VIRTUAL_ASSET_ORIGIN}/fonts/%zz`,
  ]

  for (const url of urls) {
    it(`renders without an unhandled rejection: ${url}`, async () => {
      const html = await send('/v1/html', { key: API_KEY, body: { html: `<img src="${url}"><p>x</p>` } })
      const markdown = await send('/v1/render', { key: API_KEY, body: { markdown: `![x](${url})` } })
      await new Promise((done) => setTimeout(done, 50))
      expect(unhandled).toEqual([])
      expect([html, markdown]).toEqual([200, 200])
    })
  }

  it('falls back promptly when an inline asset declares an illegal content type', async () => {
    const startedAt = Date.now()
    for (const type of ['image/png\r\nX-Injected: 1', 'image/\u0001png', 'image/图片']) {
      const status = await send('/v1/html', {
        key: API_KEY,
        body: { html: '<img src="asset://a"><p>x</p>', assets: { a: `data:${type};base64,AAAA` } },
      })
      expect(status, JSON.stringify(type)).toBe(200)
    }
    expect(Date.now() - startedAt).toBeLessThan(RENDER_TIMEOUT_MS)
    expect(unhandled).toEqual([])
  })
})

describe('createRouteHandler', () => {
  const policy = {
    allowRemoteImages: true,
    remoteImageTimeoutMs: 1000,
    remoteImageMaxBytes: 1024,
    remoteImageAllowlist: [],
  }

  function fakeRoute(url: string, onFulfill: () => Promise<void> = async () => {}) {
    const fulfilled: { contentType?: string }[] = []
    const route = {
      request: () => ({ url: () => url, resourceType: () => 'image' }),
      fulfill: async (response: { contentType?: string }) => {
        fulfilled.push(response)
        await onFulfill()
      },
    }
    return { route: route as unknown as Route, fulfilled }
  }

  it('replaces remote images whose server sent an illegal content type', async () => {
    const url = 'https://images.example.test/a.png'
    const cache = createRemoteImageCache()
    await cache.getOrCompute(url, async () => ({ body: Buffer.from('x'), contentType: 'image/\u00e9' }))
    const { route, fulfilled } = fakeRoute(url)
    await createRouteHandler(assets, { current: {} }, policy, cache)(route)
    expect(fulfilled.map((response) => response.contentType)).toEqual(['image/svg+xml'])
  })

  it('never rejects, even when the page is gone and nothing can be fulfilled', async () => {
    const { route } = fakeRoute(`${INLINE_ASSET_ORIGIN}a`, () => Promise.reject(new Error('page closed')))
    const handler = createRouteHandler(assets, { current: { a: 'AAAA' } }, policy)
    await expect(handler(route)).resolves.toBeUndefined()
  })
})
