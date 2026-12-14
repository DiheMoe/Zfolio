import { z } from 'zod'
import { LOG_LEVELS } from './domain/types.js'

const PREFIX = 'ZFOLIO_'

function rawEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[PREFIX + key]
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function parseIntEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const value = rawEnv(env, key)
  if (value === undefined) return fallback
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`环境变量 ${PREFIX}${key} 必须是整数，当前值：${value}`)
  }
  return Number.parseInt(value, 10)
}

function parseBoolEnv(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const value = rawEnv(env, key)
  if (value === undefined) return fallback
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  throw new Error(`环境变量 ${PREFIX}${key} 必须是 true 或 false，当前值：${value}`)
}

function parseListEnv(env: NodeJS.ProcessEnv, key: string): string[] {
  const value = rawEnv(env, key)
  if (value === undefined) return []
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0)
}

const ConfigSchema = z.object({
  logLevel: z.enum(LOG_LEVELS),
  apiKey: z.string().min(1).optional(),
  enableDocs: z.boolean(),
  concurrency: z.number().int().min(1).max(32),
  maxQueueSize: z.number().int().min(1).max(256),
  renderTimeoutMs: z.number().int().min(1000).max(120_000),
  maxSingleHeight: z.number().int().min(1000).max(32_000),
  cacheMaxEntries: z.number().int().min(0).max(1024),
  cacheMaxMb: z.number().int().min(0).max(1024),
  cacheTtlMs: z.number().int().min(0).max(86_400_000),
  allowRemoteImages: z.boolean(),
  remoteImageAllowlist: z.array(z.string()),
})

export type AppConfig = z.infer<typeof ConfigSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = {
    logLevel: rawEnv(env, 'LOG_LEVEL') ?? 'info',
    apiKey: rawEnv(env, 'API_KEY'),
    enableDocs: parseBoolEnv(env, 'ENABLE_DOCS', true),
    concurrency: parseIntEnv(env, 'CONCURRENCY', 2),
    maxQueueSize: parseIntEnv(env, 'MAX_QUEUE_SIZE', 16),
    renderTimeoutMs: parseIntEnv(env, 'RENDER_TIMEOUT_MS', 30_000),
    maxSingleHeight: parseIntEnv(env, 'MAX_SINGLE_HEIGHT', 16_000),
    cacheMaxEntries: parseIntEnv(env, 'CACHE_MAX_ENTRIES', 32),
    cacheMaxMb: parseIntEnv(env, 'CACHE_MAX_MB', 32),
    cacheTtlMs: parseIntEnv(env, 'CACHE_TTL_MS', 300_000),
    allowRemoteImages: parseBoolEnv(env, 'ALLOW_REMOTE_IMAGES', true),
    remoteImageAllowlist: parseListEnv(env, 'REMOTE_IMAGE_ALLOWLIST'),
  }

  const parsed = ConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}：${issue.message}`)
      .join('；')
    throw new Error(`配置校验失败：${details}`)
  }

  return parsed.data
}
