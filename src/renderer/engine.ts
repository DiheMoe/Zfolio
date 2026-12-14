import QRCode from 'qrcode'
import sharp from 'sharp'
import type { Page } from 'playwright-core'

// 每次渲染均为一次性 Buffer，上层已有 RenderCache，关闭 libvips 操作缓存可省下约 50 MB 常驻 RSS。
sharp.cache(false)
import { contentTooTall, invalidRequest, renderFailed, ZfolioError } from '../domain/errors.js'
import { getPalette } from '../domain/palettes.js'
import type {
  ImageFormat,
  MarkdownFeatures,
  OutputMode,
  PaletteDefinition,
  RenderedPage,
  RenderMeta,
  RenderOutcome,
  RenderSpec,
  SplitMode,
} from '../domain/types.js'
import { composeCodeSnapHtml } from '../codesnap/composer.js'
import type { CodeSnapSpec } from '../codesnap/presets.js'
import { composeRawHtml, type HtmlRenderSpec } from '../html/composer.js'
import { extractFrontmatter } from '../markdown/frontmatter.js'
import type { CodeHighlighter } from '../markdown/highlighter.js'
import { ECHARTS_CLASS, MERMAID_CLASS, type MarkdownPipeline } from '../markdown/parser.js'
import { composeHtmlDocument, resolveEffectiveWidth } from '../template/composer.js'
import type { TemplateRegistry } from '../template/loader.js'
import type { RenderCache } from './cache.js'
import type { BrowserPool } from './pool.js'

export interface RenderEngineOptions {
  locale: string
  maxSingleHeight: number
  customFontsCss?: string
}

function mergeMeta(base: RenderMeta, override: RenderMeta): RenderMeta {
  return {
    title: override.title ?? base.title,
    subtitle: override.subtitle ?? base.subtitle,
    badge: override.badge ?? base.badge,
    tags: override.tags ?? base.tags,
    author: override.author ?? base.author,
    footer: override.footer ?? base.footer,
    timestamp: override.timestamp ?? base.timestamp,
    watermark: override.watermark ?? base.watermark,
    qrcode: override.qrcode ?? base.qrcode,
  }
}

async function generateQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#111827', light: '#ffffff' },
  })
}

async function encodeImage(
  pngBuffer: Buffer,
  format: ImageFormat,
  quality: number,
  compress = false,
  omitBackground = false,
): Promise<Buffer> {
  if (format === 'png' && !compress && omitBackground) {
    return pngBuffer
  }
  let pipeline = sharp(pngBuffer)
  if (!omitBackground) {
    pipeline = pipeline.sharpen({ sigma: 0.5, m1: 0, m2: 1.2 })
  }
  if (format === 'png') {
    if (!compress) {
      return pipeline.png({ compressionLevel: 6 }).toBuffer()
    }
    return pipeline
      .png({ palette: true, quality, compressionLevel: 9, effort: 8 })
      .toBuffer()
  }
  if (format === 'jpeg') {
    return pipeline
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer()
  }
  return pipeline.webp({ quality, effort: 6 }).toBuffer()
}

async function hydrateDiagrams(
  page: Page,
  features: MarkdownFeatures,
  palette: PaletteDefinition,
  accentColor: string,
): Promise<void> {
  if (features.mermaid) {
    await page.evaluate(
      async ({ selector, mermaidTheme }) => {
        const g = globalThis as unknown as {
          mermaid?: {
            initialize: (cfg: Record<string, unknown>) => void
            render: (id: string, src: string) => Promise<{ svg: string }>
          }
        }
        if (!g.mermaid) return
        g.mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          theme: mermaidTheme,
          fontFamily: 'sans-serif',
          flowchart: { htmlLabels: false, useMaxWidth: true, padding: 16 },
        })
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        await Promise.all(
          blocks.map(async (pre, idx) => {
            const id = `zf-mermaid-${idx}`
            const src = pre.textContent ?? ''
            try {
              const out = await g.mermaid!.render(id, src)
              const box = document.createElement('div')
              box.className = 'zf-mermaid-rendered'
              box.innerHTML = out.svg
              pre.replaceWith(box)
            } catch {
              // 语法错误时清理 Mermaid 可能挂载到 body 的临时节点，保留原始代码块降级。
              document.getElementById(id)?.remove()
              document.getElementById(`d${id}`)?.remove()
            }
          }),
        )
      },
      { selector: `pre.${MERMAID_CLASS}`, mermaidTheme: palette.mermaidTheme },
    )
  }

  if (features.echarts) {
    const chartColors =
      accentColor !== palette.tokens.accent
        ? [accentColor, '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6']
        : palette.chartColors
          ? [...palette.chartColors]
          : [accentColor, '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6']

    await page.evaluate(
      ({ selector, isDark, fg, colors }) => {
        const g = globalThis as unknown as {
          echarts?: {
            init: (
              el: HTMLElement,
              theme?: string,
              opts?: { renderer: 'svg'; width: number; height: number },
            ) => { setOption: (opt: Record<string, unknown>) => void }
          }
        }
        if (!g.echarts) return
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        for (const pre of blocks) {
          const raw = pre.textContent?.trim() ?? ''
          try {
            const option = JSON.parse(raw) as Record<string, unknown>
            const figure = pre.parentElement
            const availableWidth = Math.max(
              320,
              Math.floor((figure?.clientWidth ?? 680) - 28),
            )
            const requestedHeight =
              typeof option._height === 'number' && option._height >= 160 && option._height <= 1200
                ? option._height
                : 340
            delete option._height

            const container = document.createElement('div')
            container.className = 'zf-echarts-rendered'
            container.style.width = `${availableWidth}px`
            container.style.height = `${requestedHeight}px`
            pre.replaceWith(container)

            const chart = g.echarts.init(container, isDark ? 'dark' : undefined, {
              renderer: 'svg',
              width: availableWidth,
              height: requestedHeight,
            })

            const mergedOption: Record<string, unknown> = {
              backgroundColor: 'transparent',
              color: colors,
              textStyle: { color: fg },
              ...option,
              animation: false,
            }
            if (isDark && !mergedOption.darkMode) {
              mergedOption.darkMode = true
            }
            chart.setOption(mergedOption)
          } catch {
            continue
          }
        }
      },
      {
        selector: `pre.${ECHARTS_CLASS}`,
        isDark: palette.isDark,
        fg: palette.tokens.fg,
        colors: chartColors,
      },
    )
  }
}

async function waitForPageReady(page: Page, needsRaf = false): Promise<void> {
  await page.evaluate(async (waitRaf) => {
    await document.fonts.ready.catch(() => {})
    const imgs = Array.from(document.images)
    await Promise.all(
      imgs.map((img) =>
        img.complete
          ? img.decode().catch(() => {})
          : new Promise<void>((resolve) => {
              img.addEventListener('load', () => resolve(), { once: true })
              img.addEventListener('error', () => resolve(), { once: true })
            }),
      ),
    )
    // 仅在动态注入 SVG 图表后等待一帧提交绘制；javaScriptEnabled=false 时不调度 rAF。
    if (waitRaf) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
  }, needsRaf)
}

interface ElementRect {
  x: number
  y: number
  width: number
  height: number
}

interface EncodePageOptions {
  scale: number
  format: ImageFormat
  quality: number
  compress: boolean
  index: number
  total: number
  omitBackground?: boolean
  rect: ElementRect
}

async function measureRoot(page: Page): Promise<ElementRect> {
  const rect = await page.evaluate(() => {
    const root = document.getElementById('zf-root')
    if (!root) return null
    const box = root.getBoundingClientRect()
    return {
      x: box.x,
      y: box.y,
      width: Math.round(box.width),
      height: Math.round(box.height),
    }
  })
  if (!rect) {
    throw renderFailed('页面缺少 #zf-root 渲染容器')
  }
  return rect
}

async function captureClipPng(
  page: Page,
  rect: ElementRect,
  omitBackground: boolean,
): Promise<Buffer> {
  return page.screenshot({
    type: 'png',
    omitBackground,
    fullPage: true,
    clip: {
      x: Math.max(0, rect.x),
      y: Math.max(0, rect.y),
      width: rect.width,
      height: rect.height,
    },
    animations: 'disabled',
  })
}

async function finalizePage(pngBuffer: Buffer, opts: EncodePageOptions): Promise<RenderedPage> {
  const omitBackground = opts.omitBackground ?? false
  const buffer = await encodeImage(pngBuffer, opts.format, opts.quality, opts.compress, omitBackground)
  return {
    index: opts.index,
    total: opts.total,
    width: opts.rect.width * opts.scale,
    height: opts.rect.height * opts.scale,
    format: opts.format,
    buffer,
  }
}

async function computePageSlices(
  page: Page,
  pageHeight: number,
  splitBy: SplitMode,
  maxPages: number,
): Promise<{ slices: number[][]; truncated: boolean }> {
  return page.evaluate(
    ({ targetHeight, mode, limit }) => {
      const root = document.getElementById('zf-root')
      const prose = root?.querySelector<HTMLElement>('.zf-prose')
      if (!root || !prose) return { slices: [[]], truncated: false }

      const children = Array.from(prose.children) as HTMLElement[]
      if (children.length === 0) return { slices: [[]], truncated: false }

      const rootRect = root.getBoundingClientRect()
      const proseRect = prose.getBoundingClientRect()
      const headerEl = root.querySelector<HTMLElement>('.zf-header')
      const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0
      const baseChrome = Math.max(0, rootRect.height - proseRect.height)
      const chromePage1 = baseChrome
      const chromeNext = Math.max(0, baseChrome - headerHeight)

      const isHeading = (el: HTMLElement): boolean => /^H[1-6]$/.test(el.tagName)

      const blockHeights = children.map((el) => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        const mt = Number.parseFloat(style.marginTop) || 0
        const mb = Number.parseFloat(style.marginBottom) || 0
        return rect.height + Math.max(mt, mb)
      })

      const slices: number[][] = []
      let current: number[] = []
      let currentHeight = 0

      const budgetFor = (pageIndex: number): number => {
        const chrome = pageIndex === 0 ? chromePage1 : chromeNext
        return Math.max(240, targetHeight - chrome)
      }

      const flush = () => {
        if (current.length > 0) {
          slices.push(current)
          current = []
          currentHeight = 0
        }
      }

      for (let i = 0; i < children.length; i++) {
        const el = children[i]!
        const h = blockHeights[i] ?? 0

        if (mode === 'hr' && el.tagName === 'HR') {
          flush()
          continue
        }

        if (mode === 'h2' && el.tagName === 'H2' && current.length > 0) {
          flush()
        }

        const budget = budgetFor(slices.length)

        const nextHeight = isHeading(el) && i + 1 < children.length ? (blockHeights[i + 1] ?? 0) : 0
        const projected = currentHeight + h + (isHeading(el) ? Math.min(nextHeight, budget * 0.45) : 0)

        if (current.length > 0 && projected > budget) {
          flush()
        }

        current.push(i)
        currentHeight += h
      }
      flush()

      if (slices.length > limit) {
        return { slices: slices.slice(0, limit), truncated: true }
      }
      return { slices, truncated: false }
    },
    { targetHeight: pageHeight, mode: splitBy, limit: maxPages },
  )
}

export class RenderEngine {
  private readonly templates: TemplateRegistry
  private readonly markdown: MarkdownPipeline
  private readonly highlighter: CodeHighlighter
  private readonly pool: BrowserPool
  private readonly cache: RenderCache
  private readonly opts: RenderEngineOptions

  constructor(deps: {
    templates: TemplateRegistry
    markdown: MarkdownPipeline
    highlighter: CodeHighlighter
    pool: BrowserPool
    cache: RenderCache
    opts: RenderEngineOptions
  }) {
    this.templates = deps.templates
    this.markdown = deps.markdown
    this.highlighter = deps.highlighter
    this.pool = deps.pool
    this.cache = deps.cache
    this.opts = deps.opts
  }

  async render(spec: RenderSpec): Promise<RenderOutcome> {
    return this.cache.getOrCompute(this.cache.key('markdown', spec), () => this.renderFresh(spec))
  }

  async renderCode(spec: CodeSnapSpec): Promise<RenderOutcome> {
    return this.cache.getOrCompute(this.cache.key('codesnap', spec), () =>
      this.renderCodeFresh(spec),
    )
  }

  async renderHtml(spec: HtmlRenderSpec): Promise<RenderOutcome> {
    return this.cache.getOrCompute(this.cache.key('html', spec), () => this.renderHtmlFresh(spec))
  }

  private async renderHtmlFresh(spec: HtmlRenderSpec): Promise<Omit<RenderOutcome, 'fromCache'>> {
    const startedAt = Date.now()
    const { document: docHtml, captureSelector } = composeRawHtml(
      spec,
      this.opts.locale,
      this.opts.customFontsCss,
    )
    const omitBg = spec.transparent && spec.format === 'png'

    const rawShot = await this.pool.run(
      {
        width: spec.width,
        height: spec.height ?? 600,
        scale: spec.scale,
        javaScriptEnabled: false,
        inlineAssets: spec.assets,
      },
      async (page) => {
        try {
          await page.setContent(docHtml, { waitUntil: 'load' })
          await waitForPageReady(page, false)

          if (spec.height !== undefined && !spec.selector) {
            const pngBuffer = await page.screenshot({
              type: 'png',
              omitBackground: omitBg,
              fullPage: false,
              animations: 'disabled',
            })
            return {
              pngBuffer,
              rect: { x: 0, y: 0, width: spec.width, height: spec.height },
            }
          }

          const rect = await page.evaluate((sel) => {
            const el = document.querySelector(sel)
            if (!el) return null
            const box = el.getBoundingClientRect()
            return {
              x: box.x,
              y: box.y,
              width: Math.round(box.width),
              height: Math.round(box.height),
            }
          }, captureSelector)

          if (!rect || rect.width <= 0 || rect.height <= 0) {
            throw invalidRequest(`未找到可截图的有效元素：${captureSelector}`)
          }

          const heightLimit = Math.min(spec.maxHeight, this.opts.maxSingleHeight)
          if (rect.height > heightLimit) {
            throw contentTooTall(rect.height, heightLimit)
          }

          const pngBuffer =
            rect.x >= 0 && rect.y >= 0
              ? await captureClipPng(page, rect, omitBg)
              : await page.locator(captureSelector).first().screenshot({
                  type: 'png',
                  omitBackground: omitBg,
                  animations: 'disabled',
                })
          return { pngBuffer, rect }
        } catch (err) {
          if (err instanceof ZfolioError) throw err
          throw renderFailed(
            `渲染 HTML 失败：${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      },
    )

    const pageOut = await finalizePage(rawShot.pngBuffer, {
      scale: spec.scale,
      format: spec.format,
      quality: spec.quality,
      compress: spec.compress,
      index: 1,
      total: 1,
      omitBackground: omitBg,
      rect: rawShot.rect,
    })

    return {
      mode: 'single',
      pages: [pageOut],
      truncated: false,
      durationMs: Date.now() - startedAt,
    }
  }

  private async renderCodeFresh(spec: CodeSnapSpec): Promise<Omit<RenderOutcome, 'fromCache'>> {
    const startedAt = Date.now()
    const tokenized = await this.highlighter.tokenize(spec.code, spec.language, spec.theme)
    const { html, transparent } = composeCodeSnapHtml(
      spec,
      tokenized,
      this.opts.locale,
      this.opts.customFontsCss,
    )
    const viewportWidth = spec.width ?? spec.maxWidth
    const omitBg = transparent && spec.format === 'png'

    const rawShot = await this.pool.run(
      { width: viewportWidth, scale: spec.scale, inlineAssets: {} },
      async (page) => {
        try {
          await page.setContent(html, { waitUntil: 'load' })
          await waitForPageReady(page, false)

          const rect = await measureRoot(page)
          if (rect.height > this.opts.maxSingleHeight) {
            throw contentTooTall(rect.height, this.opts.maxSingleHeight)
          }

          const pngBuffer = await captureClipPng(page, rect, omitBg)
          return { pngBuffer, rect }
        } catch (err) {
          if (err instanceof ZfolioError) throw err
          throw renderFailed(
            `渲染代码图片失败：${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      },
    )

    const pageOut = await finalizePage(rawShot.pngBuffer, {
      scale: spec.scale,
      format: spec.format,
      quality: spec.quality,
      compress: spec.compress,
      index: 1,
      total: 1,
      omitBackground: omitBg,
      rect: rawShot.rect,
    })

    return {
      mode: 'single',
      pages: [pageOut],
      truncated: false,
      durationMs: Date.now() - startedAt,
    }
  }

  private async renderFresh(spec: RenderSpec): Promise<Omit<RenderOutcome, 'fromCache'>> {
    const startedAt = Date.now()

    const fm = spec.parseFrontmatter
      ? extractFrontmatter(spec.markdown)
      : { body: spec.markdown, meta: {} }

    const templateName = spec.template ?? fm.template ?? this.templates.defaultName()
    const template = this.templates.get(templateName)

    const paletteName = spec.palette ?? fm.palette ?? template.manifest.defaultPalette
    const palette = getPalette(paletteName)

    const mergedMeta = mergeMeta(fm.meta, spec.meta)
    const width = resolveEffectiveWidth(template, spec.style)
    const qrcodeSvg = mergedMeta.qrcode ? await generateQrSvg(mergedMeta.qrcode.url) : undefined

    const parsed = await this.markdown.render(fm.body, palette.shikiTheme, spec.assets)
    const html = composeHtmlDocument({
      template,
      palette,
      bodyHtml: parsed.html,
      meta: mergedMeta,
      style: spec.style,
      features: parsed.features,
      includePageSlot: spec.output.mode !== 'single',
      locale: this.opts.locale,
      qrcodeSvg,
      customFontsCss: this.opts.customFontsCss,
    })

    const hasDiagrams = parsed.features.mermaid || parsed.features.echarts
    const pageEncodePromises: Promise<RenderedPage>[] = []

    let resolvedMode: OutputMode
    let truncated: boolean
    try {
      const outcome = await this.pool.run(
        { width, scale: spec.output.scale, inlineAssets: spec.assets },
        async (page) => {
        try {
          await page.setContent(html, { waitUntil: 'load' })
          if (hasDiagrams) {
            await hydrateDiagrams(
              page,
              parsed.features,
              palette,
              spec.style.accent ?? palette.tokens.accent,
            )
          }
          await waitForPageReady(page, hasDiagrams)

          const rootRect = await measureRoot(page)

          const shouldPaginate =
            spec.output.mode === 'paginate' ||
            (spec.output.mode === 'auto' && rootRect.height > spec.output.autoPaginateHeight)

          if (!shouldPaginate) {
            const heightLimit = Math.min(spec.output.maxHeight, this.opts.maxSingleHeight)
            if (rootRect.height > heightLimit) {
              throw contentTooTall(rootRect.height, heightLimit)
            }
            const pngBuffer = await captureClipPng(page, rootRect, false)
            pageEncodePromises.push(
              finalizePage(pngBuffer, {
                scale: spec.output.scale,
                format: spec.output.format,
                quality: spec.output.quality,
                compress: spec.output.compress,
                index: 1,
                total: 1,
                rect: rootRect,
              }),
            )
            return { resolvedMode: 'single' as OutputMode, truncated: false }
          }

          const { slices, truncated: wasTruncated } = await computePageSlices(
            page,
            spec.output.pageHeight,
            spec.output.splitBy,
            spec.output.maxPages,
          )

          const total = slices.length

          for (let pageIdx = 0; pageIdx < total; pageIdx++) {
            const indices = slices[pageIdx] ?? []
            const pageRect = await page.evaluate(
              ({ visibleIndices, currentNum, totalNum }) => {
                const root = document.getElementById('zf-root')
                const prose = root?.querySelector<HTMLElement>('.zf-prose')
                if (!root || !prose) return null

                const visibleSet = new Set(visibleIndices)
                const firstVisible = visibleIndices[0]
                const lastVisible = visibleIndices[visibleIndices.length - 1]
                const children = Array.from(prose.children) as HTMLElement[]
                for (let i = 0; i < children.length; i++) {
                  const child = children[i]!
                  child.classList.remove('zf-page-first', 'zf-page-last')
                  if (visibleSet.has(i)) {
                    child.style.removeProperty('display')
                    if (i === firstVisible) child.classList.add('zf-page-first')
                    if (i === lastVisible) child.classList.add('zf-page-last')
                  } else {
                    child.style.display = 'none'
                  }
                }

                const header = root.querySelector<HTMLElement>('.zf-header')
                if (header) {
                  if (currentNum === 1) header.style.removeProperty('display')
                  else header.style.display = 'none'
                }

                const indicators = root.querySelectorAll<HTMLElement>('.zf-page-indicator')
                for (const el of indicators) {
                  el.textContent = `${currentNum} / ${totalNum}`
                }

                const box = root.getBoundingClientRect()
                return {
                  x: box.x,
                  y: box.y,
                  width: Math.round(box.width),
                  height: Math.round(box.height),
                }
              },
              { visibleIndices: indices, currentNum: pageIdx + 1, totalNum: total },
            )

            if (!pageRect) {
              throw renderFailed('页面缺少 #zf-root 渲染容器')
            }

            const pngBuffer = await captureClipPng(page, pageRect, false)
            // 截完当前页立即丢给 libvips 线程池编码，同时 Chromium 继续切下一页，实现流水线并行。
            pageEncodePromises.push(
              finalizePage(pngBuffer, {
                scale: spec.output.scale,
                format: spec.output.format,
                quality: spec.output.quality,
                compress: spec.output.compress,
                index: pageIdx + 1,
                total,
                rect: pageRect,
              }),
            )
          }

          return {
            resolvedMode: 'paginate' as OutputMode,
            truncated: wasTruncated,
          }
        } catch (err) {
          if (err instanceof ZfolioError) throw err
          throw renderFailed(
            `渲染页面失败：${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      },
    )
      resolvedMode = outcome.resolvedMode
      truncated = outcome.truncated
    } catch (err) {
      if (pageEncodePromises.length > 0) {
        void Promise.allSettled(pageEncodePromises)
      }
      throw err
    }

    const pages = await Promise.all(pageEncodePromises)

    return {
      mode: resolvedMode,
      pages,
      truncated,
      durationMs: Date.now() - startedAt,
    }
  }
}
