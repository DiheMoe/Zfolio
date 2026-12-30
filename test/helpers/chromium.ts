import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BrowserPoolOptions } from '../../src/renderer/pool.js'

export function resolveChromiumPath(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  }
  const cacheDir = join(homedir(), '.cache', 'ms-playwright')
  if (!existsSync(cacheDir)) return undefined
  const shells = readdirSync(cacheDir)
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse()
  for (const dir of shells) {
    const candidate = join(cacheDir, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function testPoolOptions(overrides: Partial<BrowserPoolOptions> = {}): BrowserPoolOptions {
  return {
    concurrency: 2,
    maxQueueSize: 8,
    maxRendersPerPage: 50,
    renderTimeoutMs: 30_000,
    locale: 'zh-CN',
    executablePath: resolveChromiumPath(),
    networkPolicy: {
      allowRemoteImages: false,
      remoteImageTimeoutMs: 2000,
      remoteImageMaxBytes: 1024 * 1024,
      remoteImageAllowlist: [],
    },
    ...overrides,
  }
}
