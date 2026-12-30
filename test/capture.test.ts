import type { Page } from 'playwright-core'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AssetStore } from '../src/renderer/assets.js'
import { captureClipPng, encodeImage, type ElementRect } from '../src/renderer/imaging.js'
import { BrowserPool } from '../src/renderer/pool.js'
import { testPoolOptions } from './helpers/chromium.js'

const TEXT = Array.from(
  { length: 40 },
  (_, i) => `<p style="color:hsl(${i * 9} 60% 35%)">第 ${i} 段 mixed <b>Text</b> <code>code</code></p>`,
).join('')
const DECORATED = `
  <div style="height:60px;border-radius:9px;box-shadow:0 4px 12px rgba(0,0,0,.3);background:linear-gradient(90deg,#667eea,#764ba2)"></div>
  <svg width="200" height="80"><circle cx="40" cy="40" r="30" fill="#0ea5e9" opacity=".6"/></svg>
  <div style="backdrop-filter:blur(3px);filter:drop-shadow(0 2px 3px red);transform:rotate(2deg);width:100px">旋转</div>`

function screenshot(page: Page, rect: ElementRect): Promise<Buffer> {
  return page.screenshot({ type: 'png', fullPage: true, clip: rect, animations: 'disabled' })
}

async function pixels(png: Buffer) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, size: `${info.width}x${info.height}` }
}

describe('captureClipPng', () => {
  const pool = new BrowserPool(testPoolOptions(), new AssetStore())

  beforeAll(() => pool.warmup())
  afterAll(() => pool.shutdown())

  const cases: { name: string; body: string; rect: ElementRect; scale: number; js?: boolean; fast?: boolean }[] = [
    { name: 'tall page', body: TEXT + DECORATED, rect: { x: 0, y: 0, width: 700, height: 1900 }, scale: 3 },
    { name: 'content inside the viewport', body: DECORATED, rect: { x: 0, y: 0, width: 700, height: 300 }, scale: 2 },
    { name: 'fractional scale and offset clip', body: TEXT, rect: { x: 13, y: 77, width: 401, height: 903 }, scale: 1.5 },
    { name: 'viewport units and fixed elements', body: `<div style="height:80vh;background:#cde">vh</div><div style="position:fixed;bottom:0;background:#fc0">fixed</div>${TEXT}`, rect: { x: 0, y: 0, width: 700, height: 1500 }, scale: 1 },
    { name: 'JavaScript disabled', body: TEXT, rect: { x: 0, y: 0, width: 700, height: 1200 }, scale: 2, js: false },
    { name: 'CSS animation', body: '<style>@keyframes a{from{opacity:0}to{opacity:1}}</style><p style="animation:a 60s both">淡入</p>', rect: { x: 0, y: 0, width: 700, height: 200 }, scale: 1, fast: false },
    { name: 'fixed content past the page', body: '<div style="position:fixed;top:0;left:0;width:900px;height:1200px;background:#0cf">fixed</div>', rect: { x: 0, y: 0, width: 900, height: 1200 }, scale: 1, fast: false },
    { name: 'iframe', body: '<iframe srcdoc="<p>内嵌</p>"></iframe>', rect: { x: 0, y: 0, width: 700, height: 200 }, scale: 1, fast: false },
  ]

  const pageState = (page: Page) =>
    page.evaluate(() => [
      window.devicePixelRatio,
      innerWidth,
      innerHeight,
      screen.width,
      screen.height,
      screen.orientation.type,
      document.body.clientWidth,
    ])

  for (const { name, body, rect, scale, js = true, fast = true } of cases) {
    it(`matches Playwright pixel for pixel: ${name}`, async () => {
      const html = `<style>body{margin:0;font:16px/1.7 sans-serif}</style>${body}`
      const task = { width: 700, scale, javaScriptEnabled: js, inlineAssets: {} }
      // 两种截图方式必须在各自独立的页面上进行，否则 Playwright 的截图会顺带修复快速截图留下的状态问题。
      const [expected, actual] = await Promise.all([
        pool.run(task, async (page) => {
          await page.setContent(html)
          return pixels(await screenshot(page, rect))
        }),
        pool.run(task, async (page) => {
          await page.setContent(html)
          const before = await pageState(page)
          const fallback = vi.spyOn(page, 'screenshot')
          const png = await captureClipPng(page, rect, false)
          expect(fallback).toHaveBeenCalledTimes(fast ? 0 : 1)
          fallback.mockRestore()
          expect(await pageState(page)).toEqual(before)
          return pixels(png)
        }),
      ])
      expect(actual.size).toBe(expected.size)
      expect(actual.data.equals(expected.data)).toBe(true)
    })
  }

  it('leaves focused inputs to Playwright, which hides the caret', async () => {
    await pool.run({ width: 700, scale: 1, inlineAssets: {} }, async (page) => {
      await page.setContent('<input>')
      await page.focus('input')
      const fallback = vi.spyOn(page, 'screenshot')
      await captureClipPng(page, { x: 0, y: 0, width: 700, height: 100 }, false)
      expect(fallback).toHaveBeenCalledTimes(1)
      fallback.mockRestore()
    })
  })

  it('matches Playwright across consecutive slices and renders on a reused page', async () => {
    const slices = [1500, 900, 400, 1200]
    const html = `<style>body{margin:0;font:16px/1.7 sans-serif}</style>${slices
      .map((h, i) => `<section style="height:${h}px;overflow:hidden;background:hsl(${i * 90} 50% 85%)">${TEXT}</section>`)
      .join('')}`
    const captureAll = async (page: Page, capture: (page: Page, rect: ElementRect) => Promise<Buffer>) => {
      const out: Awaited<ReturnType<typeof pixels>>[] = []
      for (const width of [700, 520]) {
        await page.setViewportSize({ width, height: 600 })
        await page.setContent(html)
        for (let i = 0; i < slices.length; i++) {
          await page.evaluate((visible) => {
            document.querySelectorAll('section').forEach((el, k) => {
              el.style.display = k === visible ? '' : 'none'
            })
          }, i)
          out.push(await pixels(await capture(page, { x: 0, y: 0, width, height: slices[i]! })))
        }
        await page.goto('about:blank')
      }
      return out
    }
    const task = { width: 700, scale: 3, inlineAssets: {} }
    const [expected, actual] = await Promise.all([
      pool.run(task, (page) => captureAll(page, screenshot)),
      pool.run(task, (page) => captureAll(page, (p, rect) => captureClipPng(p, rect, false))),
    ])
    expect(actual.map((page) => page.size)).toEqual(expected.map((page) => page.size))
    expect(actual.map((page, i) => page.data.equals(expected[i]!.data))).toEqual(expected.map(() => true))
  })
})

describe('encodeImage sharpening', () => {
  it('stays visually identical to the sharpen filter it approximates', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#f5f7fa"/>
      <rect y="150" width="600" height="150" fill="#0f172a"/><g font-family="sans-serif" font-size="22">
      <text x="20" y="60" fill="#111827">深色文字 Sharpen 0123</text><text x="20" y="110" fill="#dc2626">红色文字 Text</text>
      <text x="20" y="210" fill="#38bdf8">亮蓝文字 Text</text><text x="20" y="260" fill="#e2e8f0">浅色文字 Text</text></g>
      <circle cx="480" cy="150" r="70" fill="#22c55e" opacity=".7"/></svg>`
    const source = await sharp(Buffer.from(svg)).removeAlpha().png().toBuffer()
    const reference = await pixels(await sharp(source).sharpen({ sigma: 0.5, m1: 0, m2: 1.2 }).png().toBuffer())
    const actual = await pixels((await encodeImage(source, 'png', 90)).buffer)
    let squared = 0
    for (let i = 0; i < reference.data.length; i++) squared += (reference.data[i]! - actual.data[i]!) ** 2
    expect(10 * Math.log10((255 ** 2 * reference.data.length) / squared)).toBeGreaterThan(43)
  })

  it('leaves flat colours untouched', async () => {
    const source = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#3b82f6' } }).png().toBuffer()
    const { data } = await pixels((await encodeImage(source, 'png', 90)).buffer)
    expect(data.equals((await pixels(source)).data)).toBe(true)
  })
})
