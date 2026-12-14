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
        `<!doctype html><html><body>
          <div id="m"></div>
          <div id="e" style="width:400px;height:240px"></div>
          <script src="${VIRTUAL_ASSET_ORIGIN}/mermaid/mermaid.min.js"></script>
          <script src="${VIRTUAL_ASSET_ORIGIN}/echarts/echarts.min.js"></script>
        </body></html>`,
        { waitUntil: 'load' },
      )

      const hydrated = await page.evaluate(async () => {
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
        }
      })

      expect(pageErrors).toEqual([])
      expect(hydrated).toEqual({
        hasMermaid: true,
        hasEcharts: true,
        mermaidSvg: true,
        echartsSvg: true,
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
})
