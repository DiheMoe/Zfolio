import { availableParallelism } from 'node:os'
import type { CDPSession, Page } from 'playwright-core'
import sharp from 'sharp'
import { renderFailed, ZfolioError } from '../domain/errors.js'
import type { ImageFormat, RenderedPage } from '../domain/types.js'

// 每次渲染均为一次性 Buffer，上层已有 RenderCache，关闭 libvips 操作缓存可省下约 50 MB 常驻 RSS。
sharp.cache(false)
// glibc 环境下 sharp 默认只用 1 个线程，而锐化是整个渲染里最耗时的一步；多线程输出逐像素一致。
sharp.concurrency(Math.min(4, availableParallelism()))

/**
 * 对 sharpen({ sigma: 0.5, m1: 0, m2: 1.2 }) 的卷积拟合：省去 LAB 色彩空间往返，CPU 明显更低，
 * 实际模板上与原算法的 PSNR 在 45 dB 以上，肉眼无法区分。权重之和为 1，纯色区域保持不变。
 * 四角权重必须为 0：再小的值也会让笔画外多出一圈 ±1 的像素变化，PNG 体积涨幅因此翻倍。
 */
const SHARPEN_KERNEL = {
  width: 3,
  height: 3,
  scale: 1,
  kernel: [0, -0.08, 0, -0.08, 1.32, -0.08, 0, -0.08, 0],
}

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
    pipeline = pipeline.convolve(SHARPEN_KERNEL)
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

const captureSessions = new WeakMap<Page, Promise<CDPSession>>()

function getCaptureSession(page: Page): Promise<CDPSession> {
  let session = captureSessions.get(page)
  if (!session) {
    session = page.context().newCDPSession(page)
    captureSessions.set(page, session)
  }
  return session
}

/**
 * 直接走 CDP 截图并让 Chromium 用低压缩级别编码：截图随后会被 sharp 解码重编码，压缩中间产物只是浪费时间。
 * 像素与 page.screenshot 完全一致；遇到需要 Playwright 额外处理的页面时返回 null，由调用方回退。
 */
async function captureFast(page: Page, rect: ElementRect): Promise<Buffer | null> {
  const viewport = page.viewportSize()
  if (!viewport || !Number.isInteger(rect.x) || !Number.isInteger(rect.y)) return null
  if (rect.x < 0 || rect.y < 0 || page.frames().length > 1) return null

  const { scale, needsPlaywright, pageWidth, pageHeight } = await page.evaluate(() => {
    const { documentElement: root, body } = document
    return {
      scale: window.devicePixelRatio,
      needsPlaywright:
        document.getAnimations().length > 0 ||
        document.querySelector('[autofocus]') !== null ||
        (document.activeElement !== null && document.activeElement !== body),
      pageWidth: Math.max(root.scrollWidth, root.clientWidth, body?.scrollWidth ?? 0),
      pageHeight: Math.max(root.scrollHeight, root.clientHeight, body?.scrollHeight ?? 0),
    }
  })
  // 动画要快进到终态、输入光标要隐藏、超出页面的区域要裁掉，这些由 Playwright 处理。
  if (needsPlaywright) return null
  if (rect.x + rect.width > pageWidth || rect.y + rect.height > pageHeight) return null

  const session = await getCaptureSession(page)
  // 设备参数按 CDP 会话保存，截图后 Chromium 会恢复成“发起截图的会话”的参数。
  // 若本会话没有声明，页面会被重置为 1 倍像素比，后续分页随之变糊，因此必须与 Playwright 设置的保持一致。
  await session.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    screenWidth: viewport.width,
    screenHeight: viewport.height,
    deviceScaleFactor: scale,
    screenOrientation: { angle: 0, type: 'landscapePrimary' },
    mobile: false,
  })
  const { data } = await session.send('Page.captureScreenshot', {
    format: 'png',
    optimizeForSpeed: true,
    captureBeyondViewport:
      rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height,
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 },
  })
  return Buffer.from(data, 'base64')
}

export async function captureClipPng(
  page: Page,
  rect: ElementRect,
  omitBackground: boolean,
): Promise<Buffer> {
  if (!omitBackground) {
    const fast = await captureFast(page, rect)
    if (fast) return fast
  }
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
