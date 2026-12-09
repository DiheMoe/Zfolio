import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { renderTimeout, serviceOverloaded } from '../domain/errors.js'
import type { AssetStore } from './assets.js'
import { createRouteHandler, type InlineAssetRef, type NetworkPolicy } from './network.js'

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-accelerated-2d-canvas',
  '--disable-gpu',
  '--font-render-hinting=medium',
  '--hide-scrollbars',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--enable-features=DisableLCDText',
  '--force-color-profile=srgb',
]

export interface BrowserPoolOptions {
  concurrency: number
  maxQueueSize: number
  maxRendersPerPage: number
  renderTimeoutMs: number
  locale: string
  executablePath?: string
  networkPolicy: NetworkPolicy
}

interface WorkerSlot {
  context: BrowserContext | null
  page: Page | null
  scale: number
  javaScriptEnabled: boolean
  renderCount: number
  inlineAssets: InlineAssetRef
}

interface Waiter {
  resolve: (slot: WorkerSlot) => void
  reject: (err: Error) => void
}

export class BrowserPool {
  private readonly opts: BrowserPoolOptions
  private readonly assets: AssetStore
  private browser: Browser | null = null
  private launching: Promise<Browser> | null = null
  private readonly idleSlots: WorkerSlot[] = []
  private readonly allSlots: WorkerSlot[] = []
  private readonly waiters: Waiter[] = []
  private closing = false

  constructor(opts: BrowserPoolOptions, assets: AssetStore) {
    this.opts = opts
    this.assets = assets
    for (let i = 0; i < opts.concurrency; i++) {
      const slot: WorkerSlot = {
        context: null,
        page: null,
        scale: 2,
        javaScriptEnabled: true,
        renderCount: 0,
        inlineAssets: { current: {} },
      }
      this.allSlots.push(slot)
      this.idleSlots.push(slot)
    }
  }

  async warmup(): Promise<void> {
    await this.ensureBrowser()
    await this.preparePage(this.idleSlots[0]!, 800, 600, 2, true)
  }

  isReady(): boolean {
    return !this.closing && (this.browser?.isConnected() ?? false)
  }

  async run<T>(
    params: {
      width: number
      height?: number
      scale: number
      javaScriptEnabled?: boolean
      inlineAssets: Record<string, string>
    },
    task: (page: Page) => Promise<T>,
  ): Promise<T> {
    const slot = await this.acquireSlot()
    let shouldRecycle = false
    let timer: ReturnType<typeof setTimeout> | null = null

    try {
      slot.inlineAssets.current = params.inlineAssets
      const page = await this.preparePage(
        slot,
        params.width,
        params.height ?? 600,
        params.scale,
        params.javaScriptEnabled ?? true,
      )

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          shouldRecycle = true
          void this.disposeSlot(slot)
          reject(renderTimeout(this.opts.renderTimeoutMs))
        }, this.opts.renderTimeoutMs)
      })

      const result = await Promise.race([task(page), timeoutPromise])
      slot.renderCount++
      if (slot.renderCount >= this.opts.maxRendersPerPage) {
        shouldRecycle = true
      }
      return result
    } catch (err) {
      shouldRecycle = true
      throw err
    } finally {
      if (timer) clearTimeout(timer)
      slot.inlineAssets.current = {}
      if (shouldRecycle) {
        await this.disposeSlot(slot)
      } else if (slot.page && !slot.page.isClosed()) {
        await slot.page.setContent('<!doctype html><html><body></body></html>').catch(() => {
          void this.disposeSlot(slot)
        })
      }
      this.releaseSlot(slot)
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()
      waiter?.reject(serviceOverloaded(this.opts.maxQueueSize))
    }
    await Promise.all(this.allSlots.map((slot) => this.disposeSlot(slot)))
    const b = this.browser
    this.browser = null
    if (b?.isConnected()) {
      await b.close().catch(() => {})
    }
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser
    if (this.launching) return this.launching

    this.launching = chromium
      .launch({
        headless: true,
        args: LAUNCH_ARGS,
        executablePath: this.opts.executablePath,
      })
      .then((b) => {
        this.browser = b
        this.launching = null
        b.on('disconnected', () => {
          if (this.browser === b) {
            this.browser = null
            for (const slot of this.allSlots) {
              slot.context = null
              slot.page = null
              slot.renderCount = 0
            }
          }
        })
        return b
      })
      .catch((err) => {
        this.launching = null
        throw err
      })

    return this.launching
  }

  private async preparePage(
    slot: WorkerSlot,
    width: number,
    height: number,
    scale: number,
    javaScriptEnabled: boolean,
  ): Promise<Page> {
    const browser = await this.ensureBrowser()

    const needsNewContext =
      !slot.context ||
      !slot.page ||
      slot.page.isClosed() ||
      slot.scale !== scale ||
      slot.javaScriptEnabled !== javaScriptEnabled

    if (needsNewContext) {
      await this.disposeSlot(slot)
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
        javaScriptEnabled,
        locale: this.opts.locale,
      })
      await context.route(
        '**/*',
        createRouteHandler(this.assets, slot.inlineAssets, this.opts.networkPolicy),
      )
      const page = await context.newPage()
      slot.context = context
      slot.page = page
      slot.scale = scale
      slot.javaScriptEnabled = javaScriptEnabled
      slot.renderCount = 0
      return page
    }

    await slot.page!.setViewportSize({ width, height })
    return slot.page!
  }

  private async disposeSlot(slot: WorkerSlot): Promise<void> {
    const ctx = slot.context
    slot.context = null
    slot.page = null
    slot.renderCount = 0
    if (ctx) {
      await ctx.close().catch(() => {})
    }
  }

  private acquireSlot(): Promise<WorkerSlot> {
    const idle = this.idleSlots.shift()
    if (idle) return Promise.resolve(idle)

    if (this.closing || this.waiters.length >= this.opts.maxQueueSize) {
      return Promise.reject(serviceOverloaded(this.opts.maxQueueSize))
    }

    return new Promise<WorkerSlot>((resolve, reject) => {
      this.waiters.push({ resolve, reject })
    })
  }

  private releaseSlot(slot: WorkerSlot): void {
    const next = this.waiters.shift()
    if (next) {
      next.resolve(slot)
      return
    }
    this.idleSlots.push(slot)
  }
}
