import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import pino from 'pino'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { MarkdownPipeline } from '../src/markdown/parser.js'
import { AssetStore } from '../src/renderer/assets.js'
import { RenderCache } from '../src/renderer/cache.js'
import { RenderEngine } from '../src/renderer/engine.js'
import { createRouteHandler } from '../src/renderer/network.js'
import { BrowserPool } from '../src/renderer/pool.js'
import { createHttpServer } from '../src/server/http.js'
import { VIRTUAL_ASSET_ORIGIN } from '../src/template/composer.js'
import { TemplateRegistry } from '../src/template/loader.js'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function resolveChromiumPath(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  }
  const cacheDir = join(homedir(), '.cache', 'ms-playwright')
  if (!existsSync(cacheDir)) return undefined
  const shells = readdirSync(cacheDir)
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse()
  for (const dir of shells) {
    const candidate = join(cacheDir, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

describe('HTTP API and Playwright rendering E2E', () => {
  const templates = new TemplateRegistry(resolve(process.cwd(), 'templates'))
  const assets = new AssetStore()
  const highlighter = new CodeHighlighter()
  const markdown = new MarkdownPipeline(highlighter)
  const pool = new BrowserPool(
    {
      concurrency: 2,
      maxQueueSize: 8,
      maxRendersPerPage: 20,
      renderTimeoutMs: 30_000,
      locale: 'zh-CN',
      executablePath: resolveChromiumPath(),
      networkPolicy: {
        allowRemoteImages: false,
        remoteImageTimeoutMs: 3000,
        remoteImageMaxBytes: 1024 * 1024,
        remoteImageAllowlist: [],
      },
    },
    assets,
  )
  const cache = new RenderCache({ maxEntries: 16, maxBytes: 16 * 1024 * 1024, ttlMs: 60_000 })
  const engine = new RenderEngine({
    templates,
    markdown,
    highlighter,
    pool,
    cache,
    opts: { locale: 'zh-CN', maxSingleHeight: 16_000 },
  })

  let app: Awaited<ReturnType<typeof createHttpServer>>

  beforeAll(async () => {
    assets.warmup()
    await pool.warmup()
    app = await createHttpServer({
      engine,
      templates,
      logger: pino({ level: 'silent' }),
      version: '0.1.0-test',
      enableDocs: false,
    })
  })

  afterAll(async () => {
    await app.close()
    await pool.shutdown()
    highlighter.dispose()
  })

  it('generates valid OpenAPI schema for all render endpoints and exposes template general flag', async () => {
    const oasRes = await app.inject({ method: 'GET', url: '/openapi.json' })
    expect(oasRes.statusCode).toBe(200)
    const paths = oasRes.json<{ paths: Record<string, unknown> }>().paths
    expect(paths['/v1/render']).toBeDefined()
    expect(paths['/v1/code']).toBeDefined()
    expect(paths['/v1/html']).toBeDefined()

    const tplRes = await app.inject({ method: 'GET', url: '/v1/templates' })
    expect(tplRes.statusCode).toBe(200)
    const { templates } = tplRes.json<{
      templates: Array<{ name: string; general: boolean }>
    }>()
    const byName = new Map(templates.map((t) => [t.name, t.general]))
    expect(byName.get('brief')).toBe(true)
    expect(byName.get('receipt')).toBe(false)
    expect(byName.get('digest')).toBe(false)
  })

  it('renders single PNG with math, callout, mermaid, echarts, and inline assets', async () => {
    const md = [
      '---',
      'badge: Agent 汇报',
      'title: Zfolio 集成测试报告',
      'tags: [Zefiro, QQ]',
      '---',
      '> [!TIP] 核心结论',
      '> 所有渲染管线均正常运行。',
      '',
      '公式：$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$',
      '',
      '![内联像素](asset://dot.png)',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Markdown] --> B[Zfolio]',
      '  B --> C[PNG]',
      '```',
      '',
      '```echarts',
      '{"xAxis":{"type":"category","data":["Mon","Tue","Wed"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[12,24,18]}]}',
      '```',
      '',
      '状态：<svg width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="#22c55e"/></svg> 正常',
      '',
      '<svg viewBox="0 0 600 180">',
      '  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2563eb"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient></defs>',
      '  <rect width="600" height="180" rx="14" fill="url(#bg)"/>',
      '  <text x="300" y="96" text-anchor="middle" fill="#ffffff" font-size="24" font-weight="700">Inline SVG OK</text>',
      '</svg>',
    ].join('\n')

    const res = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: md,
        template: 'brief',
        assets: { 'dot.png': TINY_PNG_DATA_URI },
      },
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('image/png')
    const expectedWidth = Number(res.headers['x-image-width'])
    const expectedHeight = Number(res.headers['x-image-height'])
    expect(expectedWidth).toBeGreaterThan(1000)
    expect(expectedHeight).toBeGreaterThan(800)
    expect(res.rawPayload.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    const meta = await sharp(res.rawPayload).metadata()
    expect(meta.width).toBe(expectedWidth)
    expect(meta.height).toBe(expectedHeight)
  })

  it('executes mermaid and echarts scripts cleanly via route handler and hydrates SVG diagrams', async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: resolveChromiumPath(),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    })
    try {
      const context = await browser.newContext()
      await context.route(
        '**/*',
        createRouteHandler(assets, { current: {} }, {
          allowRemoteImages: false,
          remoteImageTimeoutMs: 3000,
          remoteImageMaxBytes: 1024 * 1024,
          remoteImageAllowlist: [],
        }),
      )
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', (err) => pageErrors.push(err.message))

      await page.setContent(
        `<!doctype html><html><head>
          <link rel="stylesheet" href="${VIRTUAL_ASSET_ORIGIN}/katex/katex.min.css">
        </head><body>
          <span class="katex" style="font-family:KaTeX_Main">x</span>
          <div id="m"></div>
          <div id="e" style="width:400px;height:240px"></div>
          <script src="${VIRTUAL_ASSET_ORIGIN}/mermaid/mermaid.min.js"></script>
          <script src="${VIRTUAL_ASSET_ORIGIN}/echarts/echarts.min.js"></script>
        </body></html>`,
        { waitUntil: 'load' },
      )

      const hydrated = await page.evaluate(async () => {
        await document.fonts.ready
        const loadedKatexFonts = [...document.fonts]
          .filter((f) => f.status === 'loaded' && f.family.includes('KaTeX_Main'))
          .map((f) => f.family)
        const g = globalThis as unknown as {
          mermaid?: {
            initialize: (cfg: Record<string, unknown>) => void
            render: (id: string, src: string) => Promise<{ svg: string }>
          }
          echarts?: {
            init: (
              el: HTMLElement,
              theme?: string,
              opts?: { renderer: 'svg'; width: number; height: number },
            ) => { setOption: (opt: Record<string, unknown>) => void }
          }
        }
        if (!g.mermaid || !g.echarts) {
          return {
            hasMermaid: Boolean(g.mermaid),
            hasEcharts: Boolean(g.echarts),
            mermaidSvg: false,
            echartsSvg: false,
            katexFontLoaded: loadedKatexFonts.length > 0,
          }
        }
        g.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' })
        const out = await g.mermaid.render('test-m', 'flowchart LR\n  A-->B')
        document.getElementById('m')!.innerHTML = out.svg

        const chart = g.echarts.init(document.getElementById('e')!, undefined, {
          renderer: 'svg',
          width: 400,
          height: 240,
        })
        chart.setOption({
          animation: false,
          xAxis: { type: 'category', data: ['A', 'B'] },
          yAxis: { type: 'value' },
          series: [{ type: 'bar', data: [10, 20] }],
        })

        return {
          hasMermaid: true,
          hasEcharts: true,
          mermaidSvg: Boolean(document.querySelector('#m svg')),
          echartsSvg: Boolean(document.querySelector('#e svg')),
          katexFontLoaded: loadedKatexFonts.length > 0,
        }
      })

      expect(pageErrors).toEqual([])
      expect(hydrated).toEqual({
        hasMermaid: true,
        hasEcharts: true,
        mermaidSvg: true,
        echartsSvg: true,
        katexFontLoaded: true,
      })
      await context.close()
    } finally {
      await browser.close()
    }
  })

  it('renders inline SVG blocks with viewBox aspect ratio and neutralizes embedded scripts', async () => {
    const plainRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '标题下方只有一段文本。',
        output: { scale: 1 },
      },
    })
    const svgRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: [
          '标题下方有一张内联 SVG 与一张围栏 SVG：',
          '',
          '<svg viewBox="0 0 600 300" onload="document.getElementById(\'zf-root\').style.height=\'5000px\'">',
          '  <script>document.getElementById("zf-root").style.height = "5000px"</script>',
          '  <rect width="600" height="300" rx="16" fill="#1d4ed8"/>',
          '  <text x="300" y="160" text-anchor="middle" fill="#ffffff" font-size="28">SVG</text>',
          '</svg>',
          '',
          '```svg',
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<svg viewBox="0 0 600 200">',
          '  <rect width="600" height="200" rx="12" fill="#0f766e"/>',
          '  <text x="300" y="110" text-anchor="middle" fill="#ffffff" font-size="24">Fenced SVG</text>',
          '</svg>',
          '```',
        ].join('\n'),
        output: { scale: 1 },
      },
    })

    expect(plainRes.statusCode).toBe(200)
    expect(svgRes.statusCode).toBe(200)
    const plainHeight = Number(plainRes.headers['x-image-height'])
    const svgHeight = Number(svgRes.headers['x-image-height'])
    expect(svgHeight).toBeGreaterThan(plainHeight + 400)
    expect(svgHeight).toBeLessThan(2000)
    expect(svgRes.rawPayload.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    const svgMeta = await sharp(svgRes.rawPayload).metadata()
    expect(svgMeta.height).toBe(svgHeight)
  })

  it('renders paginated multi-page output and respects maxPages truncation', async () => {
    const md = [
      '## 第一节',
      '第一段内容，用于验证按二级标题切分分页。',
      '',
      '## 第二节',
      '第二段内容，应该出现在第二页。',
      '',
      '## 第三节',
      '第三段内容，超出 maxPages 后应该被截断标记。',
    ].join('\n')

    const res = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: md,
        template: 'card',
        output: {
          mode: 'paginate',
          splitBy: 'h2',
          maxPages: 2,
          format: 'jpeg',
          scale: 1,
        },
      },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json<{
      mode: string
      truncated: boolean
      pages: { index: number; total: number; format: string; data: string }[]
    }>()
    expect(body.mode).toBe('paginate')
    expect(body.truncated).toBe(true)
    expect(body.pages).toHaveLength(2)
    expect(body.pages[0]?.index).toBe(1)
    expect(body.pages[1]?.index).toBe(2)
    expect(body.pages[0]?.total).toBe(2)
    expect(Buffer.from(body.pages[0]!.data, 'base64').subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    )
  })

  it('splits oversized code blocks across pages for WebP and rejects unbreakable pages exceeding WebP pixel limits with 422', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const giantCode = Array.from({ length: 280 }, (_, i) => `const line_${i} = ${i}`).join('\n')
      const md = ['## 第一页', '```ts', giantCode, '```', '', '## 第二页', '第二页普通内容。'].join('\n')
      const splitRes = await app.inject({
        method: 'POST',
        url: '/v1/render',
        payload: {
          markdown: md,
          output: {
            mode: 'paginate',
            splitBy: 'h2',
            pageHeight: 1400,
            maxPages: 10,
            format: 'webp',
            scale: 3,
          },
        },
      })
      expect(splitRes.statusCode).toBe(200)
      const splitBody = splitRes.json<{
        mode: string
        pages: { width: number; height: number; format: string; data: string }[]
      }>()
      expect(splitBody.mode).toBe('paginate')
      expect(splitBody.pages.length).toBeGreaterThanOrEqual(4)
      for (const page of splitBody.pages) {
        expect(page.format).toBe('webp')
        expect(page.height).toBeLessThanOrEqual(16_383)
      }

      const giantSvgRes = await app.inject({
        method: 'POST',
        url: '/v1/render',
        payload: {
          markdown: '<svg width="600" height="6000" viewBox="0 0 600 6000"><rect width="600" height="6000" fill="#2563eb"/></svg>',
          output: {
            mode: 'paginate',
            format: 'webp',
            scale: 3,
          },
        },
      })
      expect(giantSvgRes.statusCode).toBe(422)
      expect(giantSvgRes.json<{ code: string }>().code).toBe('CONTENT_TOO_TALL')
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('returns structured JSON errors for unknown template, unknown palette, and height overflow', async () => {
    const missingTpl = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: { markdown: '# hi', template: 'nonexistent' },
    })
    expect(missingTpl.statusCode).toBe(404)
    expect(missingTpl.headers['content-type']).toContain('application/json')
    expect(missingTpl.json<{ code: string }>().code).toBe('TEMPLATE_NOT_FOUND')

    const missingPal = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: { markdown: '# hi', palette: 'nonexistent' },
    })
    expect(missingPal.statusCode).toBe(400)
    expect(missingPal.json<{ code: string }>().code).toBe('PALETTE_NOT_FOUND')

    const tooTall = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段长内容用于触发单图高度上限校验。\n`).join('\n'),
        output: { mode: 'single', maxHeight: 500 },
      },
    })
    expect(tooTall.statusCode).toBe(422)
    expect(tooTall.json<{ code: string }>().code).toBe('CONTENT_TOO_TALL')
  })

  it('renders CodeSnap snippet images with highlights and rejects unknown themes', async () => {
    const codeRes = await app.inject({
      method: 'POST',
      url: '/v1/code',
      payload: {
        code: [
          'func handle(ctx context.Context) error {',
          '    resp, err := client.Render(ctx, req)',
          '    if err != nil {',
          '        return fmt.Errorf("渲染失败：%w", err)',
          '    }',
          '    return sendImage(ctx, resp.Bytes)',
          '}',
        ].join('\n'),
        language: 'go',
        filename: 'internal/adapter/out/zfolio/client.go',
        theme: 'tokyo-night',
        backdrop: 'sunset',
        startLine: 40,
        highlightLines: ['41-42'],
        addedLines: [45],
        dimUnhighlighted: true,
        watermark: 'ZefiroBot',
      },
    })

    expect(codeRes.statusCode).toBe(200)
    expect(codeRes.headers['content-type']).toBe('image/png')
    expect(Number(codeRes.headers['x-image-width'])).toBeGreaterThan(800)
    expect(codeRes.rawPayload.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)

    const badTheme = await app.inject({
      method: 'POST',
      url: '/v1/code',
      payload: { code: 'const x = 1', language: 'ts', theme: 'no-such-theme' },
    })
    expect(badTheme.statusCode).toBe(400)
    expect(badTheme.json<{ code: string }>().code).toBe('INVALID_REQUEST')
  })

  it('renders raw HTML fragments, fixed-size full documents, selector crops, and disables page scripts', async () => {
    const fragRes = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: {
        html: '<div id="box"><img src="asset://avatar.png" width="24" height="24"><span>签到成功</span></div>',
        css: '#box { padding: 24px; border-radius: 16px; background: #1e293b; color: #fff; }',
        width: 480,
        transparent: true,
        assets: { 'avatar.png': TINY_PNG_DATA_URI },
      },
    })
    expect(fragRes.statusCode).toBe(200)
    expect(fragRes.headers['content-type']).toBe('image/png')
    expect(Number(fragRes.headers['x-image-width'])).toBe(1440)
    expect(fragRes.rawPayload.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)

    const fixedDocRes = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: {
        html: '<!doctype html><html><body style="background:#0f172a;color:#fff;padding:20px"><div id="target">OK</div><script>document.getElementById("target").style.height="600px"</script></body></html>',
        width: 500,
        height: 260,
        output: { scale: 1 },
      },
    })
    expect(fixedDocRes.statusCode).toBe(200)
    expect(Number(fixedDocRes.headers['x-image-width'])).toBe(500)
    expect(Number(fixedDocRes.headers['x-image-height'])).toBe(260)

    const jsBlockedRes = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: {
        html: '<div id="box" style="height:80px">A</div><script>document.getElementById("box").style.height="240px"</script>',
        width: 400,
        selector: '#box',
        output: { scale: 1 },
      },
    })
    expect(jsBlockedRes.statusCode).toBe(200)
    expect(Number(jsBlockedRes.headers['x-image-height'])).toBe(80)

    const missingSel = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: { html: '<div>hi</div>', selector: '#does-not-exist' },
    })
    expect(missingSel.statusCode).toBe(400)
    expect(missingSel.json<{ code: string }>().code).toBe('INVALID_REQUEST')

    const invalidSel = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: { html: '<div>hi</div>', selector: 'div[' },
    })
    expect(invalidSel.statusCode).toBe(400)
    expect(invalidSel.json<{ code: string; message: string }>().code).toBe('INVALID_REQUEST')
    expect(invalidSel.json<{ message: string }>().message).not.toContain('querySelector')
  })

  it('supports mode auto, mobile preset, QR code slot, PNG compression, and Bearer API key auth', async () => {
    const rawPng = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '需要区分**「份额占比下降」**与**「业务衰退」**。',
        template: 'endfield',
        meta: {
          title: '短消息自动单图',
          qrcode: { url: 'https://example.com/r/123', label: '扫码查看原文' },
        },
        style: { preset: 'mobile' },
        output: { mode: 'auto', autoPaginateHeight: 2000, compress: false },
      },
    })
    const shortAuto = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '需要区分**「份额占比下降」**与**「业务衰退」**。',
        template: 'endfield',
        meta: {
          title: '短消息自动单图',
          qrcode: { url: 'https://example.com/r/123', label: '扫码查看原文' },
        },
        style: { preset: 'mobile' },
        output: { mode: 'auto', autoPaginateHeight: 2000, compress: true },
      },
    })
    expect(shortAuto.statusCode).toBe(200)
    const rawBody = rawPng.json<{ pages: { data: string }[] }>()
    const shortBody = shortAuto.json<{
      mode: string
      pages: { width: number; height: number; data: string }[]
    }>()
    expect(shortBody.mode).toBe('single')
    expect(shortBody.pages).toHaveLength(1)
    expect(shortBody.pages[0]?.width).toBe(1560)
    expect(shortBody.pages[0]!.data.length).toBeLessThan(rawBody.pages[0]!.data.length)

    const longAuto = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: Array.from({ length: 18 }, (_, i) => `## 第 ${i + 1} 节\n这是一段用于触发 auto 模式自动分页的测试正文。\n`).join('\n'),
        template: 'digest',
        output: { mode: 'auto', autoPaginateHeight: 800, pageHeight: 700, maxPages: 3 },
      },
    })
    expect(longAuto.statusCode).toBe(200)
    const longBody = longAuto.json<{ mode: string; truncated: boolean; pages: unknown[] }>()
    expect(longBody.mode).toBe('paginate')
    expect(longBody.pages).toHaveLength(3)
    expect(longBody.truncated).toBe(true)

    const authedApp = await createHttpServer({
      engine,
      templates,
      logger: pino({ level: 'silent' }),
      version: '0.1.0-test',
      enableDocs: false,
      apiKey: 'secret-token-123',
    })
    try {
      const noKey = await authedApp.inject({ method: 'GET', url: '/v1/templates' })
      expect(noKey.statusCode).toBe(401)
      expect(noKey.json<{ code: string }>().code).toBe('UNAUTHORIZED')

      const okKey = await authedApp.inject({
        method: 'GET',
        url: '/v1/templates',
        headers: { authorization: 'Bearer secret-token-123' },
      })
      expect(okKey.statusCode).toBe(200)
    } finally {
      await authedApp.close()
    }
  })

  it('isolates same-named inline assets across reused pages and loads Chinese asset names', async () => {
    const makeSolidPng = async (r: number, g: number, b: number) => {
      const buf = await sharp({
        create: { width: 120, height: 120, channels: 4, background: { r, g, b, alpha: 1 } },
      })
        .png()
        .toBuffer()
      return `data:image/png;base64,${buf.toString('base64')}`
    }

    const countMatchingPixels = async (
      png: Buffer,
      predicate: (r: number, g: number, b: number) => boolean,
    ) => {
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      let matched = 0
      for (let i = 0; i < data.length; i += info.channels) {
        if (predicate(data[i]!, data[i + 1]!, data[i + 2]!)) {
          matched++
        }
      }
      return matched
    }

    const orangeDataUri = await makeSolidPng(249, 115, 22)
    const blueDataUri = await makeSolidPng(37, 99, 235)
    const isOrange = (r: number, g: number, b: number) => r > 220 && g > 80 && g < 150 && b < 60
    const isBlue = (r: number, g: number, b: number) => r < 70 && g > 70 && g < 140 && b > 200

    const firstRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '![图](asset://same.png)',
        template: 'plain',
        output: { scale: 1 },
        assets: { 'same.png': orangeDataUri },
      },
    })
    expect(firstRes.statusCode).toBe(200)
    expect(firstRes.headers['x-render-cache']).toBe('miss')
    expect(await countMatchingPixels(firstRes.rawPayload, isOrange)).toBeGreaterThan(5000)
    expect(await countMatchingPixels(firstRes.rawPayload, isBlue)).toBe(0)

    const secondRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '![图](asset://same.png)',
        template: 'plain',
        output: { scale: 1 },
        assets: { 'same.png': blueDataUri },
      },
    })
    expect(secondRes.statusCode).toBe(200)
    expect(secondRes.headers['x-render-cache']).toBe('miss')
    expect(secondRes.rawPayload.equals(firstRes.rawPayload)).toBe(false)
    expect(await countMatchingPixels(secondRes.rawPayload, isBlue)).toBeGreaterThan(5000)
    expect(await countMatchingPixels(secondRes.rawPayload, isOrange)).toBe(0)

    const chineseAssetRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '![中文图](asset://中文图片.png)',
        template: 'plain',
        output: { scale: 1 },
        assets: { '中文图片.png': blueDataUri },
      },
    })
    expect(chineseAssetRes.statusCode).toBe(200)
    expect(await countMatchingPixels(chineseAssetRes.rawPayload, isBlue)).toBeGreaterThan(5000)
  })

  it('splits wrapped long codeblocks, long lists, and tall tables accurately by rendered layout height', async () => {
    const wrappedLines = [
      '// short first line',
      ...Array.from(
        { length: 90 },
        (_, i) =>
          `const wrapped_item_${i} = "${'abcdefghijklmnopqrstuvwxyz0123456789_'.repeat(5)}";`,
      ),
    ].join('\n')

    const codeRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: `## 折行长代码\n\n\`\`\`ts\n${wrappedLines}\n\`\`\``,
        output: {
          mode: 'paginate',
          pageHeight: 1400,
          maxPages: 12,
          format: 'webp',
          scale: 3,
        },
      },
    })
    expect(codeRes.statusCode).toBe(200)
    const codeBody = codeRes.json<{
      mode: string
      pages: { height: number; format: string }[]
    }>()
    expect(codeBody.mode).toBe('paginate')
    expect(codeBody.pages.length).toBeGreaterThanOrEqual(4)
    for (const p of codeBody.pages) {
      expect(p.format).toBe('webp')
      expect(p.height).toBeLessThanOrEqual(16_383)
      expect(p.height / 3).toBeLessThanOrEqual(1650)
    }

    const listMd = Array.from(
      { length: 90 },
      (_, i) => `${i + 1}. 列表条目第 ${i + 1} 项，用于验证超长有序列表按真实高度分页。`,
    ).join('\n')
    const listRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: listMd,
        output: { mode: 'paginate', pageHeight: 900, maxPages: 10, scale: 1 },
      },
    })
    expect(listRes.statusCode).toBe(200)
    const listBody = listRes.json<{ pages: { height: number }[] }>()
    expect(listBody.pages.length).toBeGreaterThanOrEqual(3)
    for (const p of listBody.pages) {
      expect(p.height).toBeLessThanOrEqual(1150)
    }

    const tableMd = [
      '| 编号 | 名称 | 说明 |',
      '| --- | --- | --- |',
      ...Array.from({ length: 70 }, (_, i) => `| ${i + 1} | 项目 ${i + 1} | 这是第 ${i + 1} 行测试表格数据 |`),
    ].join('\n')
    const tableRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: tableMd,
        output: { mode: 'paginate', pageHeight: 900, maxPages: 10, scale: 1 },
      },
    })
    expect(tableRes.statusCode).toBe(200)
    const tableBody = tableRes.json<{ pages: { height: number }[] }>()
    expect(tableBody.pages.length).toBeGreaterThanOrEqual(3)
    for (const p of tableBody.pages) {
      expect(p.height).toBeLessThanOrEqual(1150)
    }
  })

  it('restores source fallback for invalid or empty ECharts options instead of leaving a blank box', async () => {
    const validChartRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '```echarts\n{"xAxis":{"type":"category","data":["A","B"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[10,20]}]}\n```',
        template: 'plain',
        output: { scale: 1 },
      },
    })
    const badTypeRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '```echarts\n{"series":[{"type":"nonexistent_series_type","data":[1,2]}]}\n```',
        template: 'plain',
        output: { scale: 1 },
      },
    })
    const emptyObjRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '```echarts\n{}\n```',
        template: 'plain',
        output: { scale: 1 },
      },
    })

    expect(validChartRes.statusCode).toBe(200)
    expect(badTypeRes.statusCode).toBe(200)
    expect(emptyObjRes.statusCode).toBe(200)

    const validH = Number(validChartRes.headers['x-image-height'])
    const badTypeH = Number(badTypeRes.headers['x-image-height'])
    const emptyObjH = Number(emptyObjRes.headers['x-image-height'])
    expect(validH).toBeGreaterThanOrEqual(360)
    expect(badTypeH).toBeLessThan(260)
    expect(emptyObjH).toBeLessThan(260)
  })

  it('auto-paginates when content exceeds custom maxHeight and returns 400 for oversized Chinese QR URLs', async () => {
    const longMd = Array.from(
      { length: 20 },
      (_, i) => `## 章节 ${i + 1}\n用于验证 auto 模式在自定义 maxHeight 小于 autoPaginateHeight 时自动分页。`,
    ).join('\n\n')
    const autoRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: longMd,
        output: {
          mode: 'auto',
          maxHeight: 750,
          autoPaginateHeight: 5000,
          pageHeight: 750,
          maxPages: 10,
          scale: 1,
        },
      },
    })
    expect(autoRes.statusCode).toBe(200)
    const autoBody = autoRes.json<{ mode: string; pages: unknown[] }>()
    expect(autoBody.mode).toBe('paginate')
    expect(autoBody.pages.length).toBeGreaterThanOrEqual(2)

    const longChineseUrl = `https://example.com/${'汉'.repeat(800)}`
    const bodyQrRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '# 二维码超长测试',
        meta: { qrcode: longChineseUrl },
      },
    })
    expect(bodyQrRes.statusCode).toBe(400)
    expect(bodyQrRes.json<{ code: string }>().code).toBe('INVALID_REQUEST')

    const fmQrRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: `---\nqrcode: ${longChineseUrl}\n---\n\n# Frontmatter 二维码超长测试`,
      },
    })
    expect(fmQrRes.statusCode).toBe(400)
    expect(fmQrRes.json<{ code: string }>().code).toBe('INVALID_REQUEST')
  })

  it('automatically recovers browser readiness after unexpected browser disconnect without new requests', async () => {
    const recoveryPool = new BrowserPool(
      {
        concurrency: 1,
        maxQueueSize: 4,
        maxRendersPerPage: 10,
        renderTimeoutMs: 15_000,
        locale: 'zh-CN',
        executablePath: resolveChromiumPath(),
        networkPolicy: {
          allowRemoteImages: false,
          remoteImageTimeoutMs: 2000,
          remoteImageMaxBytes: 1024 * 1024,
          remoteImageAllowlist: [],
        },
      },
      new AssetStore(),
    )
    try {
      await recoveryPool.warmup()
      expect(recoveryPool.isReady()).toBe(true)

      const internal = recoveryPool as unknown as {
        browser: { close: () => Promise<void> } | null
      }
      await internal.browser?.close()
      expect(recoveryPool.isReady()).toBe(false)

      const deadline = Date.now() + 8000
      while (!recoveryPool.isReady() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
      }
      expect(recoveryPool.isReady()).toBe(true)

      const title = await recoveryPool.run(
        { width: 400, scale: 1, inlineAssets: {} },
        async (page) => {
          await page.setContent('<title>recovered</title><p>ok</p>')
          return page.title()
        },
      )
      expect(title).toBe('recovered')
    } finally {
      await recoveryPool.shutdown()
    }
  })

  it('preserves ordered list start numbering, splits long paragraphs/blockquotes/details, and keeps emoji code lines intact', async () => {
    const olStart1 = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '1. 第一项\n2. 第二项',
        template: 'plain',
        output: { scale: 1 },
      },
    })
    const olStart7 = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '7. 第一项\n8. 第二项',
        template: 'plain',
        output: { scale: 1 },
      },
    })
    expect(olStart1.statusCode).toBe(200)
    expect(olStart7.statusCode).toBe(200)
    expect(olStart7.rawPayload.equals(olStart1.rawPayload)).toBe(false)

    const longParagraph = '这是一段没有空行的超长中文段落，用于测试分页引擎对长段落的真实排版高度拆分能力。'.repeat(70)
    const paraRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: longParagraph,
        output: { mode: 'paginate', pageHeight: 750, maxPages: 10, scale: 1 },
      },
    })
    expect(paraRes.statusCode).toBe(200)
    const paraBody = paraRes.json<{ pages: { height: number }[] }>()
    expect(paraBody.pages.length).toBeGreaterThanOrEqual(3)
    for (const p of paraBody.pages) {
      expect(p.height).toBeLessThanOrEqual(950)
    }

    const longQuoteAndDetails = [
      ...Array.from({ length: 16 }, (_, i) => `> 引用第 ${i + 1} 段：用于验证超长引用块能够跨页拆分而不会挤爆单页高度。`),
      '',
      '<details>',
      '<summary>详细日志</summary>',
      '',
      ...Array.from({ length: 16 }, (_, i) => `折叠块第 ${i + 1} 段：用于验证超长折叠块也能在分页模式下正常切分。\n`),
      '</details>',
    ].join('\n')
    const containerRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: longQuoteAndDetails,
        output: { mode: 'paginate', pageHeight: 750, maxPages: 12, scale: 1 },
      },
    })
    expect(containerRes.statusCode).toBe(200)
    const containerBody = containerRes.json<{ pages: { height: number }[] }>()
    expect(containerBody.pages.length).toBeGreaterThanOrEqual(3)
    for (const p of containerBody.pages) {
      expect(p.height).toBeLessThanOrEqual(950)
    }

    const emojiSingleLine = `const banner = "${'🚀🎉👨‍👩‍👧‍👦中文abc'.repeat(160)}";`
    const emojiCodeRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: `\`\`\`ts\n${emojiSingleLine}\n\`\`\``,
        output: { mode: 'paginate', pageHeight: 700, maxPages: 10, scale: 1 },
      },
    })
    expect(emojiCodeRes.statusCode).toBe(200)
    const emojiBody = emojiCodeRes.json<{ pages: { height: number }[] }>()
    expect(emojiBody.pages.length).toBeGreaterThanOrEqual(2)
    for (const p of emojiBody.pages) {
      expect(p.height).toBeLessThanOrEqual(900)
    }
  })

  it('reports exact encoded PNG dimensions for clipped HTML, fits narrow ECharts, validates QR consistently, and exposes OpenAPI responses', async () => {
    const clippedHtmlRes = await app.inject({
      method: 'POST',
      url: '/v1/html',
      payload: {
        html: '<div id="box" style="width:220px;height:120px;margin-top:-20px;background:#2563eb;color:#fff">clipped</div>',
        width: 320,
        selector: '#box',
        output: { scale: 1 },
      },
    })
    expect(clippedHtmlRes.statusCode).toBe(200)
    const clippedMeta = await sharp(clippedHtmlRes.rawPayload).metadata()
    expect(Number(clippedHtmlRes.headers['x-image-width'])).toBe(clippedMeta.width)
    expect(Number(clippedHtmlRes.headers['x-image-height'])).toBe(clippedMeta.height)

    const narrowChartRes = await app.inject({
      method: 'POST',
      url: '/v1/render',
      payload: {
        markdown: '```echarts\n{"xAxis":{"type":"category","data":["A","B","C"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[10,20,30]}]}\n```',
        template: 'plain',
        style: { width: 320 },
        output: { scale: 1 },
      },
    })
    expect(narrowChartRes.statusCode).toBe(200)
    const narrowMeta = await sharp(narrowChartRes.rawPayload).metadata()
    expect(narrowMeta.width).toBe(320)

    const midChineseUrl = `https://example.com/${'汉'.repeat(680)}`
    expect(Buffer.byteLength(midChineseUrl, 'utf8')).toBeGreaterThan(2048)
    expect(Buffer.byteLength(midChineseUrl, 'utf8')).toBeLessThan(2331)

    for (const badQr of [midChineseUrl, 'not-a-valid-url']) {
      const metaRes = await app.inject({
        method: 'POST',
        url: '/v1/render',
        payload: { markdown: '# QR', meta: { qrcode: badQr } },
      })
      const fmRes = await app.inject({
        method: 'POST',
        url: '/v1/render',
        payload: { markdown: `---\nqrcode: ${badQr}\n---\n\n# QR` },
      })
      expect(metaRes.statusCode).toBe(400)
      expect(fmRes.statusCode).toBe(400)
    }

    const openapiRes = await app.inject({ method: 'GET', url: '/openapi.json' })
    expect(openapiRes.statusCode).toBe(200)
    const spec = openapiRes.json<{
      paths: Record<string, { post?: { responses?: Record<string, { content?: Record<string, unknown> }> } }>
    }>()
    for (const path of ['/v1/render', '/v1/code', '/v1/html']) {
      const responses = spec.paths[path]?.post?.responses
      expect(responses?.['200']?.content?.['image/png']).toBeDefined()
      expect(responses?.['200']?.content?.['application/json']).toBeDefined()
      expect(responses?.['400']).toBeDefined()
      expect(responses?.['422']).toBeDefined()
    }
  })

  it('enforces renderTimeoutMs across queued waiting time in BrowserPool', async () => {
    const tightPool = new BrowserPool(
      {
        concurrency: 1,
        maxQueueSize: 4,
        maxRendersPerPage: 10,
        renderTimeoutMs: 400,
        locale: 'zh-CN',
        executablePath: resolveChromiumPath(),
        networkPolicy: {
          allowRemoteImages: false,
          remoteImageTimeoutMs: 2000,
          remoteImageMaxBytes: 1024 * 1024,
          remoteImageAllowlist: [],
        },
      },
      new AssetStore(),
    )
    try {
      await tightPool.warmup()
      const task1 = tightPool.run({ width: 320, scale: 1, inlineAssets: {} }, async () => {
        await new Promise((r) => setTimeout(r, 320))
        return 'ok1'
      })
      const task2 = tightPool.run({ width: 320, scale: 1, inlineAssets: {} }, async () => {
        await new Promise((r) => setTimeout(r, 250))
        return 'ok2'
      })

      const [r1, r2] = await Promise.allSettled([task1, task2])
      expect(r1.status).toBe('fulfilled')
      expect(r2.status).toBe('rejected')
      if (r2.status === 'rejected') {
        expect(String(r2.reason)).toContain('超时')
      }
    } finally {
      await tightPool.shutdown()
    }
  })

  it('clears JS globals between renders and reclaims extra idle slots without breaking reuse', async () => {
    const slimPool = new BrowserPool(
      {
        concurrency: 2,
        maxQueueSize: 4,
        maxRendersPerPage: 10,
        renderTimeoutMs: 15_000,
        idleSlotTtlMs: 120,
        locale: 'zh-CN',
        executablePath: resolveChromiumPath(),
        networkPolicy: {
          allowRemoteImages: false,
          remoteImageTimeoutMs: 2000,
          remoteImageMaxBytes: 1024 * 1024,
          remoteImageAllowlist: [],
        },
      },
      new AssetStore(),
    )
    try {
      await slimPool.warmup()
      // 触发 2 并发拉起第 2 个槽位，并在 window 上写入标记验证不会跨请求残留
      await Promise.all([
        slimPool.run({ width: 320, scale: 1, heavy: true, inlineAssets: {} }, async (page) => {
          await page.setContent('<script>window.__leaked = "secret-a"</script><p>a</p>')
          await new Promise((r) => setTimeout(r, 80))
        }),
        slimPool.run({ width: 320, scale: 1, heavy: true, inlineAssets: {} }, async (page) => {
          await page.setContent('<script>window.__leaked = "secret-b"</script><p>b</p>')
          await new Promise((r) => setTimeout(r, 80))
        }),
      ])

      // 等待超过 idleSlotTtlMs 让多余并发槽位自动回收
      await new Promise((r) => setTimeout(r, 250))

      const leaked = await slimPool.run({ width: 320, scale: 1, inlineAssets: {} }, async (page) => {
        await page.setContent('<p>clean</p>')
        return page.evaluate(() => (globalThis as { __leaked?: string }).__leaked ?? null)
      })
      expect(leaked).toBeNull()

      // 再次 2 并发应能无缝重新拉起第 2 槽位
      const results = await Promise.all([
        slimPool.run({ width: 320, scale: 1, inlineAssets: {} }, async (page) => {
          await page.setContent('<p>burst-1</p>')
          return page.textContent('p')
        }),
        slimPool.run({ width: 320, scale: 1, inlineAssets: {} }, async (page) => {
          await page.setContent('<p>burst-2</p>')
          return page.textContent('p')
        }),
      ])
      expect(results.sort()).toEqual(['burst-1', 'burst-2'])
    } finally {
      await slimPool.shutdown()
    }
  })
})
