import { createHash } from 'node:crypto'
import type { RenderedPage, RenderOutcome } from '../domain/types.js'

interface CacheEntry {
  outcome: Omit<RenderOutcome, 'fromCache'>
  bytes: number
  createdAt: number
}

export interface RenderCacheOptions {
  maxEntries: number
  maxBytes: number
  ttlMs: number
}

function outcomeBytes(pages: readonly RenderedPage[]): number {
  let total = 0
  for (const page of pages) total += page.buffer.length
  return total
}

export class RenderCache {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly ttlMs: number
  private readonly entries = new Map<string, CacheEntry>()
  private readonly inFlight = new Map<string, Promise<Omit<RenderOutcome, 'fromCache'>>>()
  private currentBytes = 0

  constructor(opts: RenderCacheOptions) {
    this.maxEntries = opts.maxEntries
    this.maxBytes = opts.maxBytes
    this.ttlMs = opts.ttlMs
  }

  get enabled(): boolean {
    return this.maxEntries > 0 && this.maxBytes > 0 && this.ttlMs > 0
  }

  key(namespace: string, payload: unknown): string {
    const hash = createHash('sha256')
    hash.update(namespace)
    hash.update(':')
    hash.update(JSON.stringify(payload))
    return hash.digest('hex')
  }

  async getOrCompute(
    key: string,
    compute: () => Promise<Omit<RenderOutcome, 'fromCache'>>,
  ): Promise<RenderOutcome> {
    if (!this.enabled) {
      const fresh = await compute()
      return { ...fresh, fromCache: false }
    }

    const cached = this.entries.get(key)
    if (cached) {
      if (Date.now() - cached.createdAt < this.ttlMs) {
        this.entries.delete(key)
        this.entries.set(key, cached)
        return { ...cached.outcome, fromCache: true }
      }
      this.currentBytes -= cached.bytes
      this.entries.delete(key)
    }

    const pending = this.inFlight.get(key)
    if (pending) {
      const shared = await pending
      return { ...shared, fromCache: false }
    }

    const promise = compute()
      .then((result) => {
        this.store(key, result)
        this.inFlight.delete(key)
        return result
      })
      .catch((err) => {
        this.inFlight.delete(key)
        throw err
      })

    this.inFlight.set(key, promise)
    const outcome = await promise
    return { ...outcome, fromCache: false }
  }

  private store(key: string, outcome: Omit<RenderOutcome, 'fromCache'>): void {
    const bytes = outcomeBytes(outcome.pages)
    if (bytes > this.maxBytes) return

    const existing = this.entries.get(key)
    if (existing) {
      this.currentBytes -= existing.bytes
      this.entries.delete(key)
    }

    while (
      this.entries.size >= this.maxEntries ||
      this.currentBytes + bytes > this.maxBytes
    ) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      if (!oldest) break
      this.currentBytes -= oldest.bytes
      this.entries.delete(oldestKey)
    }

    this.entries.set(key, {
      outcome,
      bytes,
      createdAt: Date.now(),
    })
    this.currentBytes += bytes
  }
}
