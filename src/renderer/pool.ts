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
const DEFAULT_IDLE_SLOT_TTL_MS = 60_000
const RECOVERY_DELAYS_MS = [200, 500, 1000, 2000, 5000] as const

// Chromium 对重复出现的 --enable-features / --disable-features 只认最后一个，而 Playwright 会先传入自己的列表，
// 因此这里必须把它的默认项一并带上，否则等于重新打开它刻意关闭的特性。升级 Playwright 时由 test/launch-args.test.ts 校验。
const PLAYWRIGHT_ENABLED_FEATURES = ['CDPScreenshotNewSurface', 'SkipListAccountsWithoutGaiaCookies']
const PLAYWRIGHT_DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'DestroyProfileOnBrowserClose',
  'HttpsUpgrades',
  'HttpsFirstBalancedModeAutoEnable',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'AvoidCorsURLLoaderRestartOnRedirect',
  'TcpPortRandomizationWin',
  'OptimizationHints',
  'NetworkTimeServiceQuerying',
  'AimEnabled',
  'PreconnectToSearch',
  'msForceBrowserSignIn',
  'msEdgeUpdateLaunchServicesPreferredVersion',
]
const DISABLED_FEATURES = [
  ...PLAYWRIGHT_DISABLED_FEATURES,
  'Translate',
  'BackForwardCache',
  'SpareRendererForSitePerProcess',
  'InterestFeedContentSuggestions',
  'AutofillServerCommunication',
  'CertificateTransparencyComponentUpdater',
]

export const LAUNCH_ARGS: readonly string[] = [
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
  `--enable-features=${[...PLAYWRIGHT_ENABLED_FEATURES, 'DisableLCDText'].join(',')}`,
  `--disable-features=${DISABLED_FEATURES.join(',')}`,
  '--force-color-profile=srgb',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-domain-reliability',
  '--disable-client-side-phishing-detection',
  '--disable-sync',
  '--disable-default-apps',
  '--disable-breakpad',
  '--metrics-recording-only',
  '--disk-cache-size=1',
  '--media-cache-size=1',
]

export interface BrowserPoolOptions {
  concurrency: number
  maxQueueSize: number
  maxRendersPerPage: number
  renderTimeoutMs: number
  idleSlotTtlMs?: number
  locale: string
  executablePath?: string
  networkPolicy: NetworkPolicy
}

export interface RenderTaskControl {
  /** 等待期间暂停渲染计时，用于不占用浏览器的工作（例如图片编码背压）。 */
  untimed<T>(work: Promise<T>): Promise<T>
}

interface WorkerSlot {
  context: BrowserContext | null
  page: Page | null
  scale: number
  javaScriptEnabled: boolean
  renderCount: number
  inlineAssets: InlineAssetRef
  idleTimer: ReturnType<typeof setTimeout> | null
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
        idleTimer: null,
      }
      this.allSlots.push(slot)
      this.idleSlots.push(slot)
    }
  }

  async warmup(): Promise<void> {
    await this.ensureBrowser()
    // 预热 1 个常驻热槽位以消除首包冷启动，其余并发槽位按需拉起并在空闲后自动回收。
    const primary = this.allSlots[0]
    if (primary) {
      await this.preparePage(primary, 800, 600, DEFAULT_SCALE, true)
    }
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
      heavy?: boolean
      inlineAssets: Record<string, string>
      inlineAssetScope?: string
    },
    task: (page: Page, control: RenderTaskControl) => Promise<T>,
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

      let expiresAt = deadline
      let finished = false
      let rejectOnTimeout: (err: Error) => void = () => {}
      const timeoutPromise = new Promise<never>((_, reject) => {
        rejectOnTimeout = reject
      })
      const armTimer = (): void => {
        timer = setTimeout(
          () => {
            shouldRecycle = true
            void this.disposeSlot(slot)
            rejectOnTimeout(renderTimeout(this.opts.renderTimeoutMs))
          },
          Math.max(0, expiresAt - Date.now()),
        )
      }
      const control: RenderTaskControl = {
        untimed: async (work) => {
          if (timer) clearTimeout(timer)
          const pausedAt = Date.now()
          try {
            return await work
          } finally {
            expiresAt += Date.now() - pausedAt
            if (!finished) armTimer()
          }
        },
      }

      armTimer()
      const result = await Promise.race([task(page, control), timeoutPromise]).finally(() => {
        finished = true
      })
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
      this.cleanupAndRelease(slot, shouldRecycle, Boolean(params.heavy))
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.clearRecoveryTimer()
    this.remoteImageCache.clear()
    for (const slot of this.allSlots) {
      this.clearIdleTimer(slot)
    }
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

  private clearIdleTimer(slot: WorkerSlot): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer)
      slot.idleTimer = null
    }
  }

  private scheduleIdleTrim(): void {
    const ttlMs = this.opts.idleSlotTtlMs ?? DEFAULT_IDLE_SLOT_TTL_MS
    if (ttlMs <= 0 || this.closing) return

    const openIdle = this.idleSlots.filter((s) => s.context !== null)
    if (openIdle.length <= 1) {
      for (const s of openIdle) this.clearIdleTimer(s)
      return
    }

    // 保留最近使用的 1 个常驻热槽位，其余突增槽位在空闲超时后释放其独立渲染进程。
    const keeper = openIdle[openIdle.length - 1]!
    this.clearIdleTimer(keeper)

    for (let i = 0; i < openIdle.length - 1; i++) {
      const extra = openIdle[i]!
      if (extra.idleTimer) continue
      extra.idleTimer = setTimeout(() => {
        extra.idleTimer = null
        if (this.closing || !this.idleSlots.includes(extra)) return
        const remainingOpen = this.idleSlots.filter((s) => s !== extra && s.context !== null).length
        if (remainingOpen >= 1) {
          void this.disposeSlot(extra)
        }
      }, ttlMs)
      extra.idleTimer.unref()
    }
  }

  private async reclaimPageMemory(page: Page): Promise<void> {
    if (page.isClosed()) return
    const cdp = await page.context().newCDPSession(page).catch(() => null)
    if (cdp) {
      await cdp.send('HeapProfiler.collectGarbage').catch(() => {})
      await cdp.detach().catch(() => {})
    }
    const noOtherActiveSlots =
      this.idleSlots.length >= this.allSlots.length - 1 && this.waiters.length === 0
    if (this.browser?.isConnected() && noOtherActiveSlots) {
      const browserCdp = await this.browser.newBrowserCDPSession().catch(() => null)
      if (browserCdp) {
        await browserCdp
          .send('Memory.simulatePressureNotification', { level: 'critical' })
          .catch(() => {})
        await browserCdp.detach().catch(() => {})
      }
    }
  }

  private cleanupAndRelease(slot: WorkerSlot, shouldRecycle: boolean, heavy: boolean): void {
    const cleanup = (async () => {
      if (shouldRecycle || this.closing) {
        await this.disposeSlot(slot)
      } else if (slot.page && !slot.page.isClosed()) {
        try {
          await slot.page.goto('about:blank', { waitUntil: 'commit' })
          if (heavy) {
            await this.reclaimPageMemory(slot.page)
          }
        } catch {
          await this.disposeSlot(slot)
        }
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
        args: [...LAUNCH_ARGS],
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
              this.clearIdleTimer(slot)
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
    this.clearIdleTimer(slot)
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
      // 从最近释放的槽位开始复用；若轮流使用，每个槽位的空闲计时都会被不断重置，永远回收不了。
      let idx = this.idleSlots.findLastIndex(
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
      this.clearIdleTimer(slot!)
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
      this.clearIdleTimer(slot)
      next.resolve(slot)
      return
    }
    this.idleSlots.push(slot)
    this.scheduleIdleTrim()
  }
}
