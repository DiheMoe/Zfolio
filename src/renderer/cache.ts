import { createHash, type Hash } from 'node:crypto'
import type { RenderedPage, RenderOutcome } from '../domain/types.js'
import { ByteLruCache } from './lru-cache.js'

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

function hashValue(hash: Hash, value: unknown): void {
  if (value === undefined) {
    hash.update('u;')
    return
  }
  if (value === null) {
    hash.update('n;')
    return
  }
  const kind = typeof value
  if (kind === 'string') {
    const str = value as string
    hash.update(`s:${str.length}:`)
    hash.update(str)
    hash.update(';')
    return
  }
  if (kind === 'number' || kind === 'boolean') {
    hash.update(`${kind[0]}:${String(value)};`)
    return
  }
  if (Array.isArray(value)) {
    hash.update(`a:${value.length}:[`)
    for (const item of value) {
      hashValue(hash, item)
    }
    hash.update('];')
    return
  }
  if (kind === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    hash.update(`o:${keys.length}:{`)
    for (const key of keys) {
      const entry = record[key]
      if (entry === undefined) continue
      hash.update(`${key.length}:${key}=`)
      hashValue(hash, entry)
    }
    hash.update('};')
    return
  }
  hash.update(`x:${String(value)};`)
}

export class RenderCache {
  private readonly store: ByteLruCache<Omit<RenderOutcome, 'fromCache'>>

  constructor(opts: RenderCacheOptions) {
    this.store = new ByteLruCache({
      ...opts,
      sizeOf: (outcome) => outcomeBytes(outcome.pages),
    })
  }

  get enabled(): boolean {
    return this.store.enabled
  }

  get size(): number {
    return this.store.size
  }

  get bytes(): number {
    return this.store.bytes
  }

  clear(): void {
    this.store.clear()
  }

  key(namespace: string, payload: unknown): string {
    const hash = createHash('sha256')
    hash.update(namespace)
    hash.update(':')
    hashValue(hash, payload)
    return hash.digest('hex')
  }

  async getOrCompute(
    key: string,
    compute: () => Promise<Omit<RenderOutcome, 'fromCache'>>,
  ): Promise<RenderOutcome> {
    const { value, hit } = await this.store.getOrCompute(key, compute)
    return { ...value, fromCache: hit }
  }
}
