import { afterEach, describe, expect, it } from 'vitest'
import { AssetStore } from '../src/renderer/assets.js'
import { BrowserPool, type BrowserPoolOptions } from '../src/renderer/pool.js'
import { testPoolOptions } from './helpers/chromium.js'

const TASK = { width: 320, scale: 1, inlineAssets: {} }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('BrowserPool', () => {
  let pool: BrowserPool | undefined

  async function createPool(overrides: Partial<BrowserPoolOptions>): Promise<BrowserPool> {
    pool = new BrowserPool(testPoolOptions(overrides), new AssetStore())
    await pool.warmup()
    return pool
  }

  afterEach(async () => {
    await pool?.shutdown()
    pool = undefined
  })

  it('releases extra slots while light sequential traffic continues', async () => {
    const p = await createPool({ idleSlotTtlMs: 400 })
    await Promise.all([p.run(TASK, () => sleep(80)), p.run(TASK, () => sleep(80))])

    const openContexts: number[] = []
    for (let i = 0; i < 6; i++) {
      await sleep(150)
      openContexts.push(await p.run(TASK, async (page) => page.context().browser()!.contexts().length))
    }
    expect(openContexts[0]).toBe(2)
    expect(openContexts.at(-1)).toBe(1)
  })

  it('does not count untimed work against the render timeout, but still times the rest', async () => {
    const p = await createPool({ concurrency: 1, renderTimeoutMs: 500 })
    await expect(
      p.run(TASK, async (page, control) => {
        await control.untimed(sleep(900))
        return page.evaluate(() => 'done')
      }),
    ).resolves.toBe('done')

    await expect(
      p.run(TASK, async (_page, control) => {
        await control.untimed(sleep(300))
        await sleep(900)
      }),
    ).rejects.toThrow('超时')
  })
})
