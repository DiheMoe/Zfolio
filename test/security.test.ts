import { Readable } from 'node:stream'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../src/config.js'
import { sanitizeSvg } from '../src/markdown/svg.js'
import { isPrivateIp } from '../src/renderer/network.js'
import { decodeBoundedResponseStream } from '../src/renderer/ssrf.js'
import { CodeSnapRequestSchema, RenderRequestSchema } from '../src/server/schemas.js'

describe('SSRF IP guard', () => {
  it('blocks loopback, RFC1918, cloud metadata, CGNAT, and private IPv6 addresses', () => {
    const blocked = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:c0a8:0101',
      '::127.0.0.1',
      '64:ff9b::127.0.0.1',
      '2002:7f00:0001::1',
      '2002:a9fe:a9fe::1',
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
      'not-an-ip',
    ]

    for (const ip of blocked) {
      expect(isPrivateIp(ip), `expected ${ip} to be blocked`).toBe(true)
    }
  })

  it('allows public IPv4 and IPv6 addresses', () => {
    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '172.32.0.1',
      '2606:4700:4700::1111',
      '::ffff:1.1.1.1',
      '::ffff:0101:0101',
    ]
    for (const ip of allowed) {
      expect(isPrivateIp(ip), `expected ${ip} to be allowed`).toBe(false)
    }
  })
})

describe('SVG sanitizer', () => {
  it('strips scripts, event handlers, foreignObject, SMIL animations, and unsafe URLs', () => {
    const hostile = [
      '<svg viewBox="0 0 200 100" onload="alert(1)">',
      '  <style>@import url("http://169.254.169.254/a.css"); .a { background: url(https://evil.test/x.png); fill: #2563eb; }</style>',
      '  <script>fetch("http://169.254.169.254/latest/meta-data/")</script>',
      '  <foreignObject width="100" height="100"><iframe src="http://127.0.0.1:9090/healthz"></iframe></foreignObject>',
      '  <a href="javascript:alert(1)"><rect class="a" width="100" height="50" onclick="evil()" style="background:url(http://evil.test/s.png);opacity:0.9"/></a>',
      '  <image href="http://169.254.169.254/secret.png" width="20" height="20"/>',
      '  <use xlink:href="https://evil.test/sprite.svg#x"/>',
      '  <animate attributeName="href" to="javascript:alert(2)"/>',
      '</svg>',
    ].join('\n')

    const clean = sanitizeSvg(hostile, { idPrefix: 'zf-svg-0-' })
    expect(clean).not.toBeNull()
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('foreignObject')
    expect(clean).not.toContain('<iframe')
    expect(clean).not.toContain('onload')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('169.254.169.254')
    expect(clean).not.toContain('evil.test')
    expect(clean).not.toContain('@import')
    expect(clean).not.toContain('<animate')
    expect(clean).toContain('fill: #2563eb')
    expect(clean).toContain('opacity:0.9')
  })

  it('rejects unclosed or non-SVG root markup', () => {
    expect(sanitizeSvg('<div><svg></svg></div>', { idPrefix: 'zf-svg-0-' })).toBeNull()
    expect(sanitizeSvg('<svg><rect width="10" height="10">', { idPrefix: 'zf-svg-0-' })).toBeNull()
  })
})

describe('CodeSnap line range validation', () => {
  it('rejects unsafe huge numbers, out-of-bounds, and reversed line ranges', () => {
    const invalidCases = [
      ['1000000000000000000000'],
      ['999999999999999999-999999999999999999'],
      ['0'],
      ['0-5'],
      ['100001'],
      ['1-100001'],
      ['10-5'],
    ]
    for (const highlightLines of invalidCases) {
      const parsed = CodeSnapRequestSchema.safeParse({
        code: 'const x = 1',
        highlightLines,
      })
      expect(parsed.success, `expected ${JSON.stringify(highlightLines)} to be rejected`).toBe(false)
    }

    const valid = CodeSnapRequestSchema.safeParse({
      code: 'const x = 1',
      highlightLines: [1, '3-5', '100000'],
    })
    expect(valid.success).toBe(true)
  })
})

describe('QR code UTF-8 byte capacity validation', () => {
  it('rejects long Chinese URLs exceeding UTF-8 byte budget', () => {
    const longChineseUrl = `https://example.com/${'汉'.repeat(800)}`
    expect(longChineseUrl.length).toBeLessThan(2048)
    expect(Buffer.byteLength(longChineseUrl, 'utf8')).toBeGreaterThan(2048)
    const parsed = RenderRequestSchema.safeParse({
      markdown: '# hi',
      meta: { qrcode: longChineseUrl },
    })
    expect(parsed.success).toBe(false)
  })
})

describe('Remote image bounded decompression', () => {
  it('decompresses gzip, deflate, and brotli streams and rejects bombs or unknown encodings', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')

    const gz = await decodeBoundedResponseStream(Readable.from([gzipSync(svg)]), 'gzip', 4096)
    expect(gz.equals(svg)).toBe(true)

    const df = await decodeBoundedResponseStream(Readable.from([deflateSync(svg)]), 'deflate', 4096)
    expect(df.equals(svg)).toBe(true)

    const br = await decodeBoundedResponseStream(Readable.from([brotliCompressSync(svg)]), 'br', 4096)
    expect(br.equals(svg)).toBe(true)

    const bomb = gzipSync(Buffer.alloc(20_000, 0x41))
    expect(bomb.length).toBeLessThan(1024)
    await expect(
      decodeBoundedResponseStream(Readable.from([bomb]), 'gzip', 2048),
    ).rejects.toThrow('超过体积上限')

    await expect(
      decodeBoundedResponseStream(Readable.from([svg]), 'gzip, br', 4096),
    ).rejects.toThrow('不支持')
  })
})

describe('Runtime configuration loading', () => {
  it('loads defaults and validates custom runtime env overrides', () => {
    const defaults = loadConfig({})
    expect(defaults.maxQueueSize).toBe(16)
    expect(defaults.renderTimeoutMs).toBe(30_000)
    expect(defaults.maxSingleHeight).toBe(16_000)
    expect(defaults.cacheMaxEntries).toBe(32)
    expect(defaults.cacheMaxMb).toBe(32)
    expect(defaults.cacheTtlMs).toBe(300_000)

    const custom = loadConfig({
      ZFOLIO_CONCURRENCY: '4',
      ZFOLIO_MAX_QUEUE_SIZE: '32',
      ZFOLIO_RENDER_TIMEOUT_MS: '45000',
      ZFOLIO_MAX_SINGLE_HEIGHT: '20000',
      ZFOLIO_CACHE_MAX_ENTRIES: '0',
      ZFOLIO_CACHE_MAX_MB: '64',
      ZFOLIO_CACHE_TTL_MS: '60000',
    })
    expect(custom.concurrency).toBe(4)
    expect(custom.maxQueueSize).toBe(32)
    expect(custom.renderTimeoutMs).toBe(45_000)
    expect(custom.maxSingleHeight).toBe(20_000)
    expect(custom.cacheMaxEntries).toBe(0)
    expect(custom.cacheMaxMb).toBe(64)
    expect(custom.cacheTtlMs).toBe(60_000)

    expect(() => loadConfig({ ZFOLIO_MAX_QUEUE_SIZE: '0' })).toThrow()
    expect(() => loadConfig({ ZFOLIO_RENDER_TIMEOUT_MS: 'abc' })).toThrow()
  })
})
