import { lookup } from 'node:dns/promises'
import type { LookupAllOptions, LookupOneOptions } from 'node:dns'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

export interface NetworkPolicy {
  allowRemoteImages: boolean
  remoteImageTimeoutMs: number
  remoteImageMaxBytes: number
  remoteImageAllowlist: readonly string[]
}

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

function parseIpv6Groups(address: string): number[] | null {
  const zoneIndex = address.indexOf('%')
  const clean = zoneIndex === -1 ? address : address.slice(0, zoneIndex)
  const parts = clean.split('::')
  if (parts.length > 2) return null

  const parseHalf = (segment: string): number[] | null => {
    if (!segment) return []
    const tokens = segment.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return null
        const octets = token.split('.').map((p) => Number.parseInt(p, 10))
        if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
          return null
        }
        out.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  const left = parseHalf(parts[0] ?? '')
  if (!left) return null
  if (parts.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parseHalf(parts[1] ?? '')
  if (!right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...Array<number>(missing).fill(0), ...right]
}

function ipv4FromLow32(g6: number, g7: number): string {
  return `${(g6 >>> 8) & 0xff}.${g6 & 0xff}.${(g7 >>> 8) & 0xff}.${g7 & 0xff}`
}

export function isPrivateIp(address: string): boolean {
  const normalized = address.trim().toLowerCase()
  const version = isIP(normalized)
  if (version === 4) {
    return isPrivateIpv4(normalized)
  }
  if (version === 6) {
    const groups = parseIpv6Groups(normalized)
    if (!groups) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    const allZeroHigh96 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    if (allZeroHigh96) {
      if (g6 === 0 && (g7 === 0 || g7 === 1)) return true
      return isPrivateIpv4(ipv4FromLow32(g6, g7))
    }
    const isIpv4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff
    if (isIpv4Mapped) {
      return isPrivateIpv4(ipv4FromLow32(g6, g7))
    }
    const isNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0
    if (isNat64) {
      return isPrivateIpv4(ipv4FromLow32(g6, g7))
    }
    if ((g0 & 0xfe00) === 0xfc00) return true
    if ((g0 & 0xffc0) === 0xfe80) return true
    if ((g0 & 0xffc0) === 0xfec0) return true
    if ((g0 & 0xff00) === 0xff00) return true
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
    if (g0 === 0x2001 && g1 === 0x0db8) return true
    if (g0 === 0x2001 && g1 === 0x0000) return true
    if (g0 === 0x2002) return true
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

interface PinnedAddress {
  address: string
  family: 4 | 6
}

async function resolvePublicTarget(url: URL, policy: NetworkPolicy): Promise<PinnedAddress> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅允许 http 或 https 协议')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  if (!matchesAllowlist(hostname, policy.remoteImageAllowlist)) {
    throw new Error('域名不在允许列表中')
  }

  const literalVersion = isIP(hostname)
  if (literalVersion !== 0) {
    if (isPrivateIp(hostname)) {
      throw new Error('禁止访问内网或回环地址')
    }
    return { address: hostname, family: literalVersion as 4 | 6 }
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
  const first = records[0]!
  return { address: first.address, family: first.family === 6 ? 6 : 4 }
}

function readBoundedStream(
  stream: Readable,
  maxBytes: number,
  onAbort?: () => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      stream.destroy()
      onAbort?.()
      reject(err)
    }

    stream.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.byteLength
      if (total > maxBytes) {
        fail(new Error('外链图片超过体积上限'))
        return
      }
      chunks.push(chunk)
    })
    stream.once('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks, total))
    })
    stream.once('error', (err) => fail(err))
    stream.once('aborted', () => fail(new Error('外链图片读取中断')))
  })
}

export function decodeBoundedResponseStream(
  res: Readable,
  contentEncoding: string | undefined,
  maxBytes: number,
): Promise<Buffer> {
  const encoding = contentEncoding?.trim().toLowerCase() ?? ''
  if (!encoding || encoding === 'identity') {
    return readBoundedStream(res, maxBytes)
  }

  let decoder: Readable
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    decoder = createGunzip()
  } else if (encoding === 'deflate') {
    decoder = createInflate()
  } else if (encoding === 'br') {
    decoder = createBrotliDecompress()
  } else {
    res.resume()
    return Promise.reject(new Error(`不支持的外链图片压缩编码：${encoding}`))
  }

  res.once('error', (err) => decoder.destroy(err))
  res.once('aborted', () => decoder.destroy(new Error('外链图片读取中断')))
  res.pipe(decoder as unknown as NodeJS.WritableStream)
  return readBoundedStream(decoder, maxBytes, () => res.destroy())
}

function requestWithPinnedIp(
  url: URL,
  pinned: PinnedAddress,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; headers: IncomingMessage['headers']; body: Buffer | null }> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:'
    const transport = isHttps ? httpsRequest : httpRequest
    const port = url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80
    const hostname = url.hostname.replace(/^\[|\]$/g, '')

    const pinnedLookup = (
      _host: string,
      options: LookupOneOptions | LookupAllOptions,
      callback: (
        err: NodeJS.ErrnoException | null,
        address: string | { address: string; family: number }[],
        family?: number,
      ) => void,
    ) => {
      if (typeof options === 'object' && options?.all) {
        callback(null, [{ address: pinned.address, family: pinned.family }])
        return
      }
      callback(null, pinned.address, pinned.family)
    }

    const req = transport(
      {
        protocol: url.protocol,
        hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        servername: isHttps && isIP(hostname) === 0 ? hostname : undefined,
        lookup: pinnedLookup as never,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Host: url.host,
          'User-Agent': 'Zfolio/0.3 (+https://github.com/DiheMoe/Zfolio)',
          'Accept-Encoding': 'identity',
          Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,*/*;q=0.5',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          res.resume()
          resolve({ status, headers: res.headers, body: null })
          return
        }

        if (status < 200 || status >= 300) {
          res.resume()
          reject(new Error(`外链图片响应异常：HTTP ${status}`))
          return
        }

        const rawContentType = Array.isArray(res.headers['content-type'])
          ? res.headers['content-type'][0]
          : res.headers['content-type']
        const contentType = rawContentType?.split(';')[0]?.trim().toLowerCase() ?? ''
        if (!contentType.startsWith('image/')) {
          res.resume()
          reject(new Error(`外链响应类型不是图片：${contentType}`))
          return
        }

        const rawLength = Array.isArray(res.headers['content-length'])
          ? res.headers['content-length'][0]
          : res.headers['content-length']
        if (rawLength) {
          const parsedLength = Number.parseInt(rawLength, 10)
          if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
            res.resume()
            reject(new Error('外链图片声明体积超过上限'))
            return
          }
        }

        const rawEncoding = Array.isArray(res.headers['content-encoding'])
          ? res.headers['content-encoding'][0]
          : res.headers['content-encoding']

        decodeBoundedResponseStream(res, rawEncoding, maxBytes)
          .then((body) => resolve({ status, headers: res.headers, body }))
          .catch(reject)
      },
    )

    req.once('error', reject)
    req.end()
  })
}

export async function fetchSafeRemoteImage(
  rawUrl: string,
  policy: NetworkPolicy,
): Promise<{ body: Buffer; contentType: string }> {
  let currentUrl = new URL(rawUrl)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const pinned = await resolvePublicTarget(currentUrl, policy)
    const response = await requestWithPinnedIp(
      currentUrl,
      pinned,
      policy.remoteImageTimeoutMs,
      policy.remoteImageMaxBytes,
    )

    if (response.status >= 300 && response.status < 400) {
      const rawLoc = response.headers.location
      const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error('外链图片重定向无效或次数过多')
      }
      currentUrl = new URL(location, currentUrl)
      continue
    }

    if (!response.body) {
      throw new Error('外链图片响应为空')
    }

    const rawContentType = Array.isArray(response.headers['content-type'])
      ? response.headers['content-type'][0]
      : response.headers['content-type']
    const contentType =
      rawContentType?.split(';')[0]?.trim().toLowerCase() ?? 'application/octet-stream'
    return { body: response.body, contentType }
  }

  throw new Error('外链图片请求失败')
}
