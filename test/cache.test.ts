import { describe, expect, it } from 'vitest'
import { RenderCache } from '../src/renderer/cache.js'

function fakeOutcome(size: number) {
  return {
    mode: 'single' as const,
    pages: [
      {
        index: 1,
        total: 1,
        width: 800,
        height: 400,
        format: 'png' as const,
        buffer: Buffer.alloc(size, 1),
      },
    ],
    truncated: false,
    durationMs: 50,
  }
}

describe('render cache', () => {
  it('deduplicates concurrent renders and evicts by byte budget', async () => {
    const cache = new RenderCache({ maxEntries: 5, maxBytes: 150, ttlMs: 60_000 })
    let calls = 0

    const [a, b] = await Promise.all([
      cache.getOrCompute('k1', async () => {
        calls++
        await new Promise((r) => setTimeout(r, 20))
        return fakeOutcome(100)
      }),
      cache.getOrCompute('k1', async () => {
        calls++
        return fakeOutcome(100)
      }),
    ])

    expect(calls).toBe(1)
    expect(a.fromCache).toBe(false)
    expect(b.fromCache).toBe(false)

    const hit = await cache.getOrCompute('k1', async () => {
      calls++
      return fakeOutcome(100)
    })
    expect(hit.fromCache).toBe(true)
    expect(calls).toBe(1)

    await cache.getOrCompute('k2', async () => fakeOutcome(100))
    const afterEvict = await cache.getOrCompute('k1', async () => {
      calls++
      return fakeOutcome(100)
    })
    expect(afterEvict.fromCache).toBe(false)
    expect(calls).toBe(2)
  })

  it('bypasses cache completely when maxEntries is zero', async () => {
    const cache = new RenderCache({ maxEntries: 0, maxBytes: 1024, ttlMs: 60_000 })
    let calls = 0
    await cache.getOrCompute('k', async () => {
      calls++
      return fakeOutcome(16)
    })
    const second = await cache.getOrCompute('k', async () => {
      calls++
      return fakeOutcome(16)
    })
    expect(calls).toBe(2)
    expect(second.fromCache).toBe(false)
  })

  it('produces identical keys regardless of object property order', () => {
    const cache = new RenderCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 60_000 })
    const k1 = cache.key('markdown', {
      b: 2,
      a: { y: 'hello', x: [1, 2, 3] },
      assets: { 'b.png': 'BBB', 'a.png': 'AAA' },
    })
    const k2 = cache.key('markdown', {
      assets: { 'a.png': 'AAA', 'b.png': 'BBB' },
      a: { x: [1, 2, 3], y: 'hello' },
      b: 2,
    })
    const k3 = cache.key('markdown', {
      assets: { 'a.png': 'AAA', 'b.png': 'CCC' },
      a: { x: [1, 2, 3], y: 'hello' },
      b: 2,
    })
    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
  })

  it('actively sweeps expired entries after ttlMs to release buffered memory', async () => {
    const cache = new RenderCache({ maxEntries: 4, maxBytes: 1024, ttlMs: 80 })
    await cache.getOrCompute('temp-1', async () => fakeOutcome(200))
    expect(cache.size).toBe(1)
    expect(cache.bytes).toBe(200)

    await new Promise((r) => setTimeout(r, 160))
    expect(cache.size).toBe(0)
    expect(cache.bytes).toBe(0)
    cache.clear()
  })
})
