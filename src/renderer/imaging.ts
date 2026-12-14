import sharp from 'sharp'
import type { Page } from 'playwright-core'
import { renderFailed, ZfolioError } from '../domain/errors.js'
import type { ImageFormat, RenderedPage } from '../domain/types.js'

// 每次渲染均为一次性 Buffer，上层已有 RenderCache，关闭 libvips 操作缓存可省下约 50 MB 常驻 RSS。
sharp.cache(false)

export const WEBP_MAX_DIMENSION = 16_383

export interface ElementRect {
  x: number
  y: number
  width: number
  height: number
}

export interface EncodePageOptions {
  format: ImageFormat
  quality: number
  compress: boolean
  index: number
  total: number
  omitBackground?: boolean
}

export interface EncodedImage {
  buffer: Buffer
  width: number
  height: number
}

export function resolveHeightLimit(
  format: ImageFormat,
  scale: number,
  requestedMaxHeight: number,
  engineMaxHeight: number,
): number {
  const baseLimit = Math.min(requestedMaxHeight, engineMaxHeight)
  if (format === 'webp') {
    return Math.min(baseLimit, Math.floor(WEBP_MAX_DIMENSION / scale))
  }
  return baseLimit
}

export async function encodeImage(
  pngBuffer: Buffer,
  format: ImageFormat,
  quality: number,
  compress = false,
  omitBackground = false,
): Promise<EncodedImage> {
  if (format === 'png' && !compress && omitBackground) {
    const meta = await sharp(pngBuffer).metadata()
    return {
      buffer: pngBuffer,
      width: meta.width ?? 0,
      height: meta.height ?? 0,
    }
  }
  let pipeline = sharp(pngBuffer)
  if (!omitBackground) {
    pipeline = pipeline.sharpen({ sigma: 0.5, m1: 0, m2: 1.2 })
  }
  if (format === 'png') {
    const out = !compress
      ? await pipeline.png({ compressionLevel: 6 }).toBuffer({ resolveWithObject: true })
      : await pipeline
          .png({ palette: true, quality, compressionLevel: 9, effort: 8 })
          .toBuffer({ resolveWithObject: true })
    return { buffer: out.data, width: out.info.width, height: out.info.height }
  }
  if (format === 'jpeg') {
    const out = await pipeline
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer({ resolveWithObject: true })
    return { buffer: out.data, width: out.info.width, height: out.info.height }
  }
  const out = await pipeline.webp({ quality, effort: 6 }).toBuffer({ resolveWithObject: true })
  return { buffer: out.data, width: out.info.width, height: out.info.height }
}

export async function waitForPageReady(page: Page, needsRaf = false): Promise<void> {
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

export async function measureRoot(page: Page): Promise<ElementRect> {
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

export async function captureClipPng(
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

export async function finalizePage(pngBuffer: Buffer, opts: EncodePageOptions): Promise<RenderedPage> {
  const omitBackground = opts.omitBackground ?? false
  try {
    const encoded = await encodeImage(
      pngBuffer,
      opts.format,
      opts.quality,
      opts.compress,
      omitBackground,
    )
    return {
      index: opts.index,
      total: opts.total,
      width: encoded.width,
      height: encoded.height,
      format: opts.format,
      buffer: encoded.buffer,
    }
  } catch (err) {
    if (err instanceof ZfolioError) throw err
    throw renderFailed(
      `图片编码失败：${err instanceof Error ? err.message : String(err)}`,
      err,
    )
  }
}
