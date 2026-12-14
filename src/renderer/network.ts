import type { Route } from 'playwright-core'
import { INLINE_ASSET_ORIGIN } from '../markdown/parser.js'
import { VIRTUAL_ASSET_ORIGIN } from '../template/composer.js'
import type { AssetStore } from './assets.js'
import { ByteLruCache } from './lru-cache.js'
import { fetchSafeRemoteImage, isPrivateIp, type NetworkPolicy } from './ssrf.js'

export { isPrivateIp, type NetworkPolicy }

export interface RemoteImagePayload {
  body: Buffer
  contentType: string
}

export function createRemoteImageCache(opts?: {
  maxEntries?: number
  maxBytes?: number
  ttlMs?: number
}): ByteLruCache<RemoteImagePayload> {
  return new ByteLruCache({
    maxEntries: opts?.maxEntries ?? 64,
    maxBytes: opts?.maxBytes ?? 16 * 1024 * 1024,
    ttlMs: opts?.ttlMs ?? 60_000,
    sizeOf: (item) => item.body.length,
  })
}

const FALLBACK_IMAGE_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="72" viewBox="0 0 320 72">
  <rect x="0.5" y="0.5" width="319" height="71" rx="8" fill="#f1f5f9" stroke="#cbd5e1"/>
  <text x="160" y="40" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#64748b">图片加载失败或已拦截</text>
</svg>`,
  'utf8',
)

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

export interface InlineAssetRef {
  current: Record<string, string>
  scope?: string
}

export function createRouteHandler(
  assets: AssetStore,
  inlineRef: InlineAssetRef,
  policy: NetworkPolicy,
  remoteImageCache?: ByteLruCache<RemoteImagePayload>,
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
      await route.fulfill({
        status: 200,
        contentType: asset.contentType,
        headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
        body: asset.body,
      })
      return
    }

    if (urlStr.startsWith(INLINE_ASSET_ORIGIN)) {
      let rest = urlStr.slice(INLINE_ASSET_ORIGIN.length)
      if (inlineRef.scope) {
        const expectedPrefix = `${encodeURIComponent(inlineRef.scope)}/`
        if (!rest.startsWith(expectedPrefix)) {
          await fulfillFallbackImage(route)
          return
        }
        rest = rest.slice(expectedPrefix.length)
      }
      let key: string
      try {
        key = decodeURIComponent(rest)
      } catch {
        await fulfillFallbackImage(route)
        return
      }
      const raw = inlineRef.current[key]
      if (!raw) {
        await fulfillFallbackImage(route)
        return
      }
      const decoded = decodeInlineAsset(raw)
      await route.fulfill({
        status: 200,
        contentType: decoded.contentType,
        headers: { 'Cache-Control': 'no-store' },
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
        ? (await remoteImageCache.getOrCompute(urlStr, () => fetchSafeRemoteImage(urlStr, policy)))
            .value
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
