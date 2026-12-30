import { randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import { composeCodeSnapHtml } from '../codesnap/composer.js'
import type { CodeSnapSpec } from '../codesnap/presets.js'
import { contentTooTall, invalidRequest, renderFailed, ZfolioError } from '../domain/errors.js'
import { getPalette } from '../domain/palettes.js'
import type {
  ImageFormat,
  OutputMode,
  RenderedPage,
  RenderMeta,
  RenderOutcome,
  RenderSpec,
} from '../domain/types.js'
import { composeRawHtml, type HtmlRenderSpec } from '../html/composer.js'
import { extractFrontmatter } from '../markdown/frontmatter.js'
import type { CodeHighlighter } from '../markdown/highlighter.js'
import type { MarkdownPipeline } from '../markdown/parser.js'
import { validateQrUrl } from '../domain/validation.js'
import { composeHtmlDocument, resolveEffectiveWidth } from '../template/composer.js'
import type { TemplateRegistry } from '../template/loader.js'
import type { RenderCache } from './cache.js'
import { hydrateDiagrams } from './diagrams.js'
import {
  captureClipPng,
  finalizePage,
  measureRoot,
  resolveHeightLimit,
  waitForPageReady,
  type ElementRect,
  type EncodePageOptions,
} from './imaging.js'
import { computePageSlices, showPageSlice } from './pagination.js'
import type { BrowserPool } from './pool.js'
import { fitOverflowingTables } from './tables.js'

// 已截图但尚未编码完的 PNG 总量上限：避免长分页堆积原图，同时让常规分页无需占着浏览器槽位等编码。
const MAX_PENDING_ENCODE_BYTES = 32 * 1024 * 1024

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
  const validationError = validateQrUrl(url)
  if (validationError) {
    throw invalidRequest(validationError)
  }
  try {
    return await QRCode.toString(url, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#111827', light: '#ffffff' },
    })
  } catch (err) {
    throw invalidRequest(
      `二维码内容无法编码：${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

async function finalizeSingleOutcome(
  pngBuffer: Buffer,
  opts: { format: ImageFormat; quality: number; compress: boolean; omitBackground: boolean },
  startedAt: number,
): Promise<Omit<RenderOutcome, 'fromCache'>> {
  const page = await finalizePage(pngBuffer, {
    ...opts,
    index: 1,
    total: 1,
  })
  return {
    mode: 'single',
    pages: [page],
    truncated: false,
    durationMs: Date.now() - startedAt,
  }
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
    const inlineAssetScope = Object.keys(spec.assets).length > 0 ? randomUUID() : undefined
    const composed = composeRawHtml(
      spec,
      this.opts.locale,
      this.opts.customFontsCss,
      inlineAssetScope,
    )
    let docHtml: string | null = composed.document
    const captureSelector = composed.captureSelector
    const omitBg = spec.transparent && spec.format === 'png'

    const pngBuffer = await this.pool.run(
      {
        width: spec.width,
        height: spec.height ?? 600,
        scale: spec.scale,
        javaScriptEnabled: false,
        inlineAssets: spec.assets,
        inlineAssetScope,
      },
      async (page) => {
        try {
          await page.setContent(docHtml!, { waitUntil: 'load' })
          docHtml = null
          await waitForPageReady(page, false)

          const heightLimit = resolveHeightLimit(
            spec.format,
            spec.scale,
            spec.maxHeight,
            this.opts.maxSingleHeight,
          )

          if (spec.height !== undefined && !spec.selector) {
            if (spec.height > heightLimit) {
              throw contentTooTall(spec.height, heightLimit)
            }
            return page.screenshot({
              type: 'png',
              omitBackground: omitBg,
              fullPage: false,
              animations: 'disabled',
            })
          }

          const measured = await page.evaluate((sel) => {
            let el: Element | null
            try {
              el = document.querySelector(sel)
            } catch {
              return { invalidSelector: true as const }
            }
            if (!el) return null
            const box = el.getBoundingClientRect()
            return {
              invalidSelector: false as const,
              x: box.x,
              y: box.y,
              width: Math.round(box.width),
              height: Math.round(box.height),
            }
          }, captureSelector)

          if (measured?.invalidSelector) {
            throw invalidRequest(`无效的 CSS 选择器：${captureSelector}`)
          }

          if (!measured || measured.width <= 0 || measured.height <= 0) {
            throw invalidRequest(`未找到可截图的有效元素：${captureSelector}`)
          }

          if (measured.height > heightLimit) {
            throw contentTooTall(measured.height, heightLimit)
          }

          const rect: ElementRect = {
            x: measured.x,
            y: measured.y,
            width: measured.width,
            height: measured.height,
          }

          return rect.x >= 0 && rect.y >= 0
            ? captureClipPng(page, rect, omitBg)
            : page.locator(captureSelector).first().screenshot({
                type: 'png',
                omitBackground: omitBg,
                animations: 'disabled',
              })
        } catch (err) {
          if (err instanceof ZfolioError) throw err
          throw renderFailed(
            `渲染 HTML 失败：${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      },
    )

    return finalizeSingleOutcome(
      pngBuffer,
      {
        format: spec.format,
        quality: spec.quality,
        compress: spec.compress,
        omitBackground: omitBg,
      },
      startedAt,
    )
  }

  private async renderCodeFresh(spec: CodeSnapSpec): Promise<Omit<RenderOutcome, 'fromCache'>> {
    const startedAt = Date.now()
    const tokenized = await this.highlighter.tokenize(spec.code, spec.language, spec.theme)
    const composedCode = composeCodeSnapHtml(
      spec,
      tokenized,
      this.opts.locale,
      this.opts.customFontsCss,
    )
    let codeHtml: string | null = composedCode.html
    const transparent = composedCode.transparent
    const viewportWidth = spec.width ?? spec.maxWidth
    const omitBg = transparent && spec.format === 'png'

    const pngBuffer = await this.pool.run(
      { width: viewportWidth, scale: spec.scale, inlineAssets: {} },
      async (page) => {
        try {
          await page.setContent(codeHtml!, { waitUntil: 'load' })
          codeHtml = null
          await waitForPageReady(page, false)

          const rect = await measureRoot(page)
          const heightLimit = resolveHeightLimit(
            spec.format,
            spec.scale,
            this.opts.maxSingleHeight,
            this.opts.maxSingleHeight,
          )
          if (rect.height > heightLimit) {
            throw contentTooTall(rect.height, heightLimit)
          }

          return captureClipPng(page, rect, omitBg)
        } catch (err) {
          if (err instanceof ZfolioError) throw err
          throw renderFailed(
            `渲染代码图片失败：${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      },
    )

    return finalizeSingleOutcome(
      pngBuffer,
      {
        format: spec.format,
        quality: spec.quality,
        compress: spec.compress,
        omitBackground: omitBg,
      },
      startedAt,
    )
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
    const inlineAssetScope = Object.keys(spec.assets).length > 0 ? randomUUID() : undefined

    const parsed = await this.markdown.render(
      fm.body,
      palette.shikiTheme,
      spec.assets,
      inlineAssetScope,
    )
    let html: string | null = composeHtmlDocument({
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
    type SettledPage = { ok: true; page: RenderedPage } | { ok: false; err: unknown }
    const pageEncodePromises: Promise<SettledPage>[] = []
    let pendingEncodeBytes = 0
    let notifyEncoded: () => void = () => {}
    const waitForEncodeCapacity = async (): Promise<void> => {
      while (pendingEncodeBytes >= MAX_PENDING_ENCODE_BYTES) {
        await new Promise<void>((resolveWait) => {
          notifyEncoded = resolveWait
        })
      }
    }
    const enqueueEncode = (pngBuffer: Buffer, opts: EncodePageOptions): void => {
      const bytes = pngBuffer.byteLength
      pendingEncodeBytes += bytes
      pageEncodePromises.push(
        finalizePage(pngBuffer, opts)
          .then(
            (page) => ({ ok: true as const, page }),
            (err: unknown) => ({ ok: false as const, err }),
          )
          .finally(() => {
            pendingEncodeBytes -= bytes
            notifyEncoded()
          }),
      )
    }

    const { resolvedMode, truncated } = await this.pool.run(
      {
        width,
        scale: spec.output.scale,
        heavy: hasDiagrams,
        inlineAssets: spec.assets,
        inlineAssetScope,
      },
      async (page, control) => {
        try {
          await page.setContent(html!, { waitUntil: 'load' })
          html = null
          if (hasDiagrams) {
            await hydrateDiagrams(
              page,
              parsed.features,
              palette,
              spec.style.accent ?? palette.tokens.accent,
            )
          }
          await waitForPageReady(page, hasDiagrams)
          if (parsed.html.includes('<table')) {
            await fitOverflowingTables(page)
          }

          const rootRect = await measureRoot(page)

          const singleHeightLimit = resolveHeightLimit(
            spec.output.format,
            spec.output.scale,
            spec.output.maxHeight,
            this.opts.maxSingleHeight,
          )

          const shouldPaginate =
            spec.output.mode === 'paginate' ||
            (spec.output.mode === 'auto' &&
              rootRect.height > Math.min(spec.output.autoPaginateHeight, singleHeightLimit))

          if (!shouldPaginate) {
            if (rootRect.height > singleHeightLimit) {
              throw contentTooTall(rootRect.height, singleHeightLimit)
            }
            const pngBuffer = await captureClipPng(page, rootRect, false)
            enqueueEncode(pngBuffer, {
              format: spec.output.format,
              quality: spec.output.quality,
              compress: spec.output.compress,
              index: 1,
              total: 1,
            })
            return { resolvedMode: 'single' as OutputMode, truncated: false }
          }

          const pageHardHeightLimit = resolveHeightLimit(
            spec.output.format,
            spec.output.scale,
            this.opts.maxSingleHeight,
            this.opts.maxSingleHeight,
          )

          const { slices, truncated: wasTruncated } = await computePageSlices(
            page,
            spec.output.pageHeight,
            spec.output.splitBy,
            spec.output.maxPages,
            pageHardHeightLimit,
          )

          const total = slices.length

          for (let pageIdx = 0; pageIdx < total; pageIdx++) {
            const pageRect = await showPageSlice(page, slices[pageIdx] ?? [], pageIdx + 1, total)

            if (!pageRect) {
              throw renderFailed('页面缺少 #zf-root 渲染容器')
            }

            if (pageRect.height > pageHardHeightLimit) {
              throw contentTooTall(pageRect.height, pageHardHeightLimit)
            }

            if (pendingEncodeBytes >= MAX_PENDING_ENCODE_BYTES) {
              await control.untimed(waitForEncodeCapacity())
            }
            const pngBuffer = await captureClipPng(page, pageRect, false)
            // 截完当前页立即丢给 libvips 线程池编码，同时 Chromium 继续切下一页，实现流水线并行。
            enqueueEncode(pngBuffer, {
              format: spec.output.format,
              quality: spec.output.quality,
              compress: spec.output.compress,
              index: pageIdx + 1,
              total,
            })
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

    const settledPages = await Promise.all(pageEncodePromises)
    const pages: RenderedPage[] = []
    for (const item of settledPages) {
      if (!item.ok) {
        throw item.err
      }
      pages.push(item.page)
    }

    return {
      mode: resolvedMode,
      pages,
      truncated,
      durationMs: Date.now() - startedAt,
    }
  }
}
