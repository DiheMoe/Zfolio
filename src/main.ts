import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pino from 'pino'
import { loadConfig } from './config.js'
import { listPalettes } from './domain/palettes.js'
import { CodeHighlighter } from './markdown/highlighter.js'
import { MarkdownPipeline } from './markdown/parser.js'
import { AssetStore } from './renderer/assets.js'
import { RenderCache } from './renderer/cache.js'
import { RenderEngine } from './renderer/engine.js'
import { FontRegistry } from './renderer/fonts.js'
import { BrowserPool } from './renderer/pool.js'
import { createHttpServer } from './server/http.js'
import { createOpsServer } from './server/ops.js'
import { TemplateRegistry } from './template/loader.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '..')

const HTTP_HOST = '0.0.0.0'
const HTTP_PORT = 8080
const OPS_HOST = '0.0.0.0'
const OPS_PORT = 9090
const SHUTDOWN_GRACE_MS = 3000

const MAX_QUEUE_SIZE = 16
const MAX_RENDERS_PER_PAGE = 50
const RENDER_TIMEOUT_MS = 30_000
const MAX_SINGLE_HEIGHT = 16_000
const LOCALE = 'zh-CN'

const REMOTE_IMAGE_TIMEOUT_MS = 5000
const REMOTE_IMAGE_MAX_BYTES = 5 * 1024 * 1024

const CACHE_MAX_ENTRIES = 32
const CACHE_MAX_BYTES = 32 * 1024 * 1024
const CACHE_TTL_MS = 300_000

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(PROJECT_ROOT, 'package.json'), 'utf8')) as {
      version?: string
    }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms))
}

async function main(): Promise<void> {
  const version = readVersion()
  const config = loadConfig()

  const logger = pino({
    level: config.logLevel,
    base: { service: 'zfolio', version },
  })

  const customTemplatesPath = resolve(PROJECT_ROOT, 'custom-templates')
  const externalTemplatesDir = existsSync(customTemplatesPath) ? customTemplatesPath : undefined
  const templates = new TemplateRegistry(resolve(PROJECT_ROOT, 'templates'), externalTemplatesDir)
  logger.info(
    { count: templates.list().length, externalDir: externalTemplatesDir ?? null },
    '模板加载完成',
  )

  const customFontsPath = resolve(PROJECT_ROOT, 'custom-fonts')
  const fonts = new FontRegistry(existsSync(customFontsPath) ? customFontsPath : undefined)
  if (fonts.families.length > 0) {
    logger.info({ families: fonts.families }, '自定义字体加载完成')
  }

  const assets = new AssetStore(fonts)
  const highlighter = new CodeHighlighter()
  const markdown = new MarkdownPipeline(highlighter)
  const pool = new BrowserPool(
    {
      concurrency: config.concurrency,
      maxQueueSize: MAX_QUEUE_SIZE,
      maxRendersPerPage: MAX_RENDERS_PER_PAGE,
      renderTimeoutMs: RENDER_TIMEOUT_MS,
      locale: LOCALE,
      networkPolicy: {
        allowRemoteImages: config.allowRemoteImages,
        remoteImageTimeoutMs: REMOTE_IMAGE_TIMEOUT_MS,
        remoteImageMaxBytes: REMOTE_IMAGE_MAX_BYTES,
        remoteImageAllowlist: config.remoteImageAllowlist,
      },
    },
    assets,
  )
  const cache = new RenderCache({
    maxEntries: CACHE_MAX_ENTRIES,
    maxBytes: CACHE_MAX_BYTES,
    ttlMs: CACHE_TTL_MS,
  })
  const engine = new RenderEngine({
    templates,
    markdown,
    highlighter,
    pool,
    cache,
    opts: {
      locale: LOCALE,
      maxSingleHeight: MAX_SINGLE_HEIGHT,
      customFontsCss: assets.customFontsCss,
    },
  })

  let accepting = false

  const opsServer = createOpsServer({
    isReady: () => accepting && pool.isReady(),
    version,
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    opsServer.once('error', rejectListen)
    opsServer.listen(OPS_PORT, OPS_HOST, () => {
      opsServer.off('error', rejectListen)
      resolveListen()
    })
  })
  logger.info({ host: OPS_HOST, port: OPS_PORT }, '运维探针端口已监听')

  logger.info('开始预热渲染管线')
  assets.warmup()
  await Promise.all([
    markdown.warmup(listPalettes().map((p) => p.shikiTheme)),
    pool.warmup(),
  ])
  logger.info('渲染管线预热完成')

  const httpServer = await createHttpServer({
    engine,
    templates,
    logger,
    version,
    enableDocs: config.enableDocs,
    apiKey: config.apiKey,
  })

  await httpServer.listen({ host: HTTP_HOST, port: HTTP_PORT })
  accepting = true
  logger.info({ host: HTTP_HOST, port: HTTP_PORT }, '业务端口已监听')

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    accepting = false
    logger.info({ signal, graceMs: SHUTDOWN_GRACE_MS }, '收到退出信号，摘除就绪探针')

    await sleep(SHUTDOWN_GRACE_MS)

    const forceTimer = setTimeout(() => {
      logger.error('优雅关闭超时，强制退出')
      process.exit(1)
    }, 15_000)
    forceTimer.unref()

    try {
      await httpServer.close()
      await new Promise<void>((resolveClose) => opsServer.close(() => resolveClose()))
      await pool.shutdown()
      highlighter.dispose()
      logger.info('服务已安全退出')
      process.exit(0)
    } catch (err) {
      logger.error({ err }, '关闭服务过程中发生错误')
      process.exit(1)
    }
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err)
  process.stderr.write(`${JSON.stringify({ level: 'fatal', service: 'zfolio', msg })}\n`)
  process.exit(1)
})
