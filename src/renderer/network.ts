import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { Route } from 'playwright-core'
import { INLINE_ASSET_ORIGIN } from '../markdown/parser.js'
import { VIRTUAL_ASSET_ORIGIN } from '../template/composer.js'
import type { AssetStore } from './assets.js'

export interface NetworkPolicy {
  allowRemoteImages: boolean
  remoteImageTimeoutMs: number
  remoteImageMaxBytes: number
  remoteImageAllowlist: readonly string[]
}

const FALLBACK_IMAGE_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="72" viewBox="0 0 320 72">
  <rect x="0.5" y="0.5" width="319" height="71" rx="8" fill="#f1f5f9" stroke="#cbd5e1"/>
  <text x="160" y="40" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#64748b">图片加载失败或已拦截</text>
</svg>`,
  'utf8',
)

const MAX_REDIRECTS = 3

function isPrivateIpv4(ip: string): boolean {
  const [a, b] = ip.split('.').map((part) => Number.parseInt(part, 10))
  if (a === undefined || b === undefined) return true

  if (a === 0) return true
  if (a === 10) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

export function isPrivateIp(address: string): boolean {
  const normalized = address.trim().toLowerCase()
  const version = isIP(normalized)
  if (version === 4) {
    return isPrivateIpv4(normalized)
  }
  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length)
      if (isIP(mapped) === 4) return isPrivateIpv4(mapped)
    }
    const firstHextet = normalized.split(':')[0] ?? ''
    if (firstHextet.startsWith('fc') || firstHextet.startsWith('fd')) return true
    if (/^fe[89ab]/.test(firstHextet)) return true
    if (firstHextet.startsWith('ff')) return true
    return false
  }
  return true
}

function matchesAllowlist(hostname: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true
  const host = hostname.toLowerCase()
  return allowlist.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1)
      return host.endsWith(suffix) && host.length > suffix.length
    }
    return host === pattern
  })
}

async function assertPublicTarget(url: URL, policy: NetworkPolicy): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅允许 http 或 https 协议')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  if (!matchesAllowlist(hostname, policy.remoteImageAllowlist)) {
    throw new Error('域名不在允许列表中')
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateIp(hostname)) {
      throw new Error('禁止访问内网或回环地址')
    }
    return
  }

  const records = await lookup(hostname, { all: true, verbatim: true })
  if (records.length === 0) {
    throw new Error('域名解析结果为空')
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error('域名解析指向内网或保留地址')
    }
  }
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('外链图片超过体积上限')
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

async function fetchSafeRemoteImage(
  rawUrl: string,
  policy: NetworkPolicy,
): Promise<{ body: Buffer; contentType: string }> {
  let currentUrl = new URL(rawUrl)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicTarget(currentUrl, policy)

    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(policy.remoteImageTimeoutMs),
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,*/*;q=0.5',
      },
    })

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error('外链图片重定向无效或次数过多')
      }
      currentUrl = new URL(location, currentUrl)
      continue
    }

    if (!response.ok || !response.body) {
      throw new Error(`外链图片响应异常：HTTP ${response.status}`)
    }

    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    if (!contentType.startsWith('image/')) {
      throw new Error(`外链响应类型不是图片：${contentType}`)
    }

    const contentLength = response.headers.get('content-length')
    if (contentLength) {
      const parsedLength = Number.parseInt(contentLength, 10)
      if (Number.isFinite(parsedLength) && parsedLength > policy.remoteImageMaxBytes) {
        throw new Error('外链图片声明体积超过上限')
      }
    }

    const body = await readBoundedBody(response.body, policy.remoteImageMaxBytes)
    return { body, contentType }
  }

  throw new Error('外链图片请求失败')
}

function decodeInlineAsset(raw: string): { body: Buffer; contentType: string } {
  const dataUriMatch = /^data:([^;,]+);base64,(.+)$/s.exec(raw)
  if (dataUriMatch?.[1] && dataUriMatch[2]) {
    return {
      contentType: dataUriMatch[1],
      body: Buffer.from(dataUriMatch[2], 'base64'),
    }
  }
  return {
    contentType: 'application/octet-stream',
    body: Buffer.from(raw, 'base64'),
  }
}

function fulfillFallbackImage(route: Route): Promise<void> {
  return route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: FALLBACK_IMAGE_SVG,
  })
}

interface CachedRemoteImage {
  body: Buffer
  contentType: string
  createdAt: number
}

export class RemoteImageCache {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly ttlMs: number
  private readonly entries = new Map<string, CachedRemoteImage>()
  private readonly inFlight = new Map<string, Promise<{ body: Buffer; contentType: string }>>()
  private currentBytes = 0

  constructor(opts?: { maxEntries?: number; maxBytes?: number; ttlMs?: number }) {
    this.maxEntries = opts?.maxEntries ?? 64
    this.maxBytes = opts?.maxBytes ?? 16 * 1024 * 1024
    this.ttlMs = opts?.ttlMs ?? 60_000
  }

  async getOrFetch(
    url: string,
    fetcher: () => Promise<{ body: Buffer; contentType: string }>,
  ): Promise<{ body: Buffer; contentType: string }> {
    const cached = this.entries.get(url)
    if (cached) {
      if (Date.now() - cached.createdAt < this.ttlMs) {
        this.entries.delete(url)
        this.entries.set(url, cached)
        return { body: cached.body, contentType: cached.contentType }
      }
      this.currentBytes -= cached.body.length
      this.entries.delete(url)
    }

    const pending = this.inFlight.get(url)
    if (pending) return pending

    const promise = fetcher()
      .then((res) => {
        this.store(url, res)
        this.inFlight.delete(url)
        return res
      })
      .catch((err) => {
        this.inFlight.delete(url)
        throw err
      })

    this.inFlight.set(url, promise)
    return promise
  }

  private store(url: string, res: { body: Buffer; contentType: string }): void {
    const size = res.body.length
    if (size > this.maxBytes) return

    const existing = this.entries.get(url)
    if (existing) {
      this.currentBytes -= existing.body.length
      this.entries.delete(url)
    }

    while (this.entries.size >= this.maxEntries || this.currentBytes + size > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      if (!oldest) break
      this.currentBytes -= oldest.body.length
      this.entries.delete(oldestKey)
    }

    this.entries.set(url, {
      body: res.body,
      contentType: res.contentType,
      createdAt: Date.now(),
    })
    this.currentBytes += size
  }
}

export interface InlineAssetRef {
  current: Record<string, string>
}

export function createRouteHandler(
  assets: AssetStore,
  inlineRef: InlineAssetRef,
  policy: NetworkPolicy,
  remoteImageCache?: RemoteImageCache,
): (route: Route) => Promise<void> {
  return async (route: Route) => {
    const request = route.request()
    const urlStr = request.url()

    if (urlStr.startsWith('data:') || urlStr.startsWith('about:')) {
      await route.continue()
      return
    }

    if (urlStr.startsWith(VIRTUAL_ASSET_ORIGIN)) {
      const parsed = new URL(urlStr)
      const asset = assets.resolve(parsed.pathname)
      if (!asset) {
        await route.fulfill({ status: 404, body: '' })
        return
      }
      const headers: Record<string, string> = {
        'Cache-Control': 'public, max-age=31536000, immutable',
      }
      if (asset.contentEncoding) {
        headers['Content-Encoding'] = asset.contentEncoding
      }
      await route.fulfill({
        status: 200,
        contentType: asset.contentType,
        headers,
        body: asset.body,
      })
      return
    }

    if (urlStr.startsWith(INLINE_ASSET_ORIGIN)) {
      const key = decodeURIComponent(urlStr.slice(INLINE_ASSET_ORIGIN.length))
      const raw = inlineRef.current[key]
      if (!raw) {
        await fulfillFallbackImage(route)
        return
      }
      const decoded = decodeInlineAsset(raw)
      await route.fulfill({
        status: 200,
        contentType: decoded.contentType,
        body: decoded.body,
      })
      return
    }

    if (request.resourceType() !== 'image') {
      await route.abort('blockedbyclient')
      return
    }

    if (!policy.allowRemoteImages) {
      await fulfillFallbackImage(route)
      return
    }

    try {
      const fetched = remoteImageCache
        ? await remoteImageCache.getOrFetch(urlStr, () => fetchSafeRemoteImage(urlStr, policy))
        : await fetchSafeRemoteImage(urlStr, policy)
      await route.fulfill({
        status: 200,
        contentType: fetched.contentType,
        body: fetched.body,
      })
    } catch {
      await fulfillFallbackImage(route)
    }
  }
}
