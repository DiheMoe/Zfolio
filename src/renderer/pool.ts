import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { renderTimeout, serviceOverloaded } from '../domain/errors.js'
import type { AssetStore } from './assets.js'
import {
  createRemoteImageCache,
  createRouteHandler,
  type InlineAssetRef,
  type NetworkPolicy,
} from './network.js'

const DEFAULT_SCALE = 3
const RECOVERY_DELAYS_MS = [200, 500, 1000, 2000, 5000] as const

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-accelerated-2d-canvas',
  '--disable-gpu',
  '--font-render-hinting=full',
  '--hide-scrollbars',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--enable-features=DisableLCDText',
  '--force-color-profile=srgb',
  '--no-first-run',
  '--mute-audio',
  '--disable-extensions',
  '--disable-sync',
  '--disable-default-apps',
  '--disable-breakpad',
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
  timer?: ReturnType<typeof setTimeout>
}

export class BrowserPool {
  private readonly opts: BrowserPoolOptions
  private readonly assets: AssetStore
  private readonly remoteImageCache = createRemoteImageCache()
  private browser: Browser | null = null
  private launching: Promise<Browser> | null = null
  private readonly idleSlots: WorkerSlot[] = []
  private readonly allSlots: WorkerSlot[] = []
  private readonly waiters: Waiter[] = []
  private readonly pendingCleanups = new Set<Promise<void>>()
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null
  private recoveryAttempt = 0
  private closing = false

  constructor(opts: BrowserPoolOptions, assets: AssetStore) {
    this.opts = opts
    this.assets = assets
    for (let i = 0; i < opts.concurrency; i++) {
      const slot: WorkerSlot = {
        context: null,
        page: null,
        scale: DEFAULT_SCALE,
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
    await Promise.all(
      this.allSlots.map((slot) => this.preparePage(slot, 800, 600, DEFAULT_SCALE, true)),
    )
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
      inlineAssetScope?: string
    },
    task: (page: Page) => Promise<T>,
  ): Promise<T> {
    const jsEnabled = params.javaScriptEnabled ?? true
    const deadline = Date.now() + this.opts.renderTimeoutMs
    const slot = await this.acquireSlot(params.scale, jsEnabled, this.opts.renderTimeoutMs)
    let shouldRecycle = false
    let timer: ReturnType<typeof setTimeout> | null = null

    try {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        throw renderTimeout(this.opts.renderTimeoutMs)
      }

      slot.inlineAssets.current = params.inlineAssets
      slot.inlineAssets.scope = params.inlineAssetScope
      const page = await this.preparePage(
        slot,
        params.width,
        params.height ?? 600,
        params.scale,
        jsEnabled,
      )

      const runBudgetMs = deadline - Date.now()
      if (runBudgetMs <= 0) {
        shouldRecycle = true
        throw renderTimeout(this.opts.renderTimeoutMs)
      }

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          shouldRecycle = true
          void this.disposeSlot(slot)
          reject(renderTimeout(this.opts.renderTimeoutMs))
        }, runBudgetMs)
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
      slot.inlineAssets.scope = undefined
      this.cleanupAndRelease(slot, shouldRecycle)
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.clearRecoveryTimer()
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()
      if (waiter?.timer) clearTimeout(waiter.timer)
      waiter?.reject(serviceOverloaded(this.opts.maxQueueSize))
    }
    if (this.pendingCleanups.size > 0) {
      await Promise.allSettled([...this.pendingCleanups])
    }
    if (this.launching) {
      await this.launching.catch(() => {})
    }
    await Promise.all(this.allSlots.map((slot) => this.disposeSlot(slot)))
    const b = this.browser
    this.browser = null
    if (b?.isConnected()) {
      await b.close().catch(() => {})
    }
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = null
    }
  }

  private scheduleRecovery(): void {
    if (this.closing || this.browser?.isConnected() || this.launching || this.recoveryTimer) {
      return
    }
    const delay =
      RECOVERY_DELAYS_MS[Math.min(this.recoveryAttempt, RECOVERY_DELAYS_MS.length - 1)]!
    this.recoveryAttempt++
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null
      if (this.closing || this.browser?.isConnected()) return
      void this.ensureBrowser().catch(() => {
        if (!this.closing) {
          this.scheduleRecovery()
        }
      })
    }, delay)
    this.recoveryTimer.unref()
  }

  private cleanupAndRelease(slot: WorkerSlot, shouldRecycle: boolean): void {
    const cleanup = (async () => {
      if (shouldRecycle || this.closing) {
        await this.disposeSlot(slot)
      } else if (slot.page && !slot.page.isClosed()) {
        await slot.page
          .evaluate(() => {
            document.head.replaceChildren()
            document.body.replaceChildren()
          })
          .catch(() => this.disposeSlot(slot))
      }
    })().finally(() => {
      this.pendingCleanups.delete(cleanup)
      this.releaseSlot(slot)
    })

    this.pendingCleanups.add(cleanup)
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
        this.launching = null
        if (this.closing) {
          void b.close().catch(() => {})
          return b
        }
        this.clearRecoveryTimer()
        this.recoveryAttempt = 0
        this.browser = b
        b.on('disconnected', () => {
          if (this.browser === b) {
            this.browser = null
            for (const slot of this.allSlots) {
              slot.context = null
              slot.page = null
              slot.renderCount = 0
            }
            if (!this.closing) {
              this.scheduleRecovery()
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
        createRouteHandler(
          this.assets,
          slot.inlineAssets,
          this.opts.networkPolicy,
          this.remoteImageCache,
        ),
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

  private acquireSlot(
    scale: number,
    javaScriptEnabled: boolean,
    timeoutMs: number,
  ): Promise<WorkerSlot> {
    if (this.idleSlots.length > 0) {
      let idx = this.idleSlots.findIndex(
        (s) =>
          s.context !== null &&
          s.page !== null &&
          !s.page.isClosed() &&
          s.scale === scale &&
          s.javaScriptEnabled === javaScriptEnabled,
      )
      if (idx === -1) {
        idx = this.idleSlots.findIndex((s) => s.context === null)
      }
      if (idx === -1) idx = 0
      const [slot] = this.idleSlots.splice(idx, 1)
      return Promise.resolve(slot!)
    }

    if (this.closing || this.waiters.length >= this.opts.maxQueueSize) {
      return Promise.reject(serviceOverloaded(this.opts.maxQueueSize))
    }

    return new Promise<WorkerSlot>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject }
      waiter.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter)
        if (idx !== -1) {
          this.waiters.splice(idx, 1)
          reject(renderTimeout(timeoutMs))
        }
      }, timeoutMs)
      waiter.timer.unref()
      this.waiters.push(waiter)
    })
  }

  private releaseSlot(slot: WorkerSlot): void {
    if (this.closing) {
      void this.disposeSlot(slot)
      return
    }
    const next = this.waiters.shift()
    if (next) {
      if (next.timer) clearTimeout(next.timer)
      next.resolve(slot)
      return
    }
    this.idleSlots.push(slot)
  }
}
