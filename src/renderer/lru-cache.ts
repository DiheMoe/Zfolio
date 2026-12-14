export interface ByteLruCacheOptions<V> {
  maxEntries: number
  maxBytes: number
  ttlMs: number
  sizeOf: (value: V) => number
}

interface CacheEntry<V> {
  value: V
  bytes: number
  createdAt: number
}

export class ByteLruCache<V> {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly ttlMs: number
  private readonly sizeOf: (value: V) => number
  private readonly entries = new Map<string, CacheEntry<V>>()
  private readonly inFlight = new Map<string, Promise<V>>()
  private currentBytes = 0

  constructor(opts: ByteLruCacheOptions<V>) {
    this.maxEntries = opts.maxEntries
    this.maxBytes = opts.maxBytes
    this.ttlMs = opts.ttlMs
    this.sizeOf = opts.sizeOf
  }

  get enabled(): boolean {
    return this.maxEntries > 0 && this.maxBytes > 0 && this.ttlMs > 0
  }

  async getOrCompute(key: string, compute: () => Promise<V>): Promise<{ value: V; hit: boolean }> {
    if (!this.enabled) {
      return { value: await compute(), hit: false }
    }

    const cached = this.entries.get(key)
    if (cached) {
      if (Date.now() - cached.createdAt < this.ttlMs) {
        this.entries.delete(key)
        this.entries.set(key, cached)
        return { value: cached.value, hit: true }
      }
      this.currentBytes -= cached.bytes
      this.entries.delete(key)
    }

    const pending = this.inFlight.get(key)
    if (pending) {
      return { value: await pending, hit: false }
    }

    const promise = compute()
      .then((value) => {
        this.store(key, value)
        this.inFlight.delete(key)
        return value
      })
      .catch((err) => {
        this.inFlight.delete(key)
        throw err
      })

    this.inFlight.set(key, promise)
    return { value: await promise, hit: false }
  }

  private store(key: string, value: V): void {
    const bytes = this.sizeOf(value)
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

    this.entries.set(key, { value, bytes, createdAt: Date.now() })
    this.currentBytes += bytes
  }
}
