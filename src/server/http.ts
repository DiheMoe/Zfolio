import { timingSafeEqual } from 'node:crypto'
import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
} from 'fastify'
import fastifySwagger from '@fastify/swagger'
import fastifySwaggerUi from '@fastify/swagger-ui'
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod'
import type { Logger } from 'pino'
import { CURATED_CODE_THEMES, listBackdrops, WINDOW_STYLES } from '../codesnap/presets.js'
import { unauthorized, ZfolioError } from '../domain/errors.js'
import { listPalettes } from '../domain/palettes.js'
import type { ImageFormat, RenderOutcome } from '../domain/types.js'
import type { RenderEngine } from '../renderer/engine.js'
import type { TemplateRegistry } from '../template/loader.js'
import {
  CodePresetsResponseSchema,
  CodeSnapRequestSchema,
  HtmlRenderRequestSchema,
  PalettesResponseSchema,
  RenderRequestSchema,
  TemplatesResponseSchema,
  toCodeSnapSpec,
  toHtmlRenderSpec,
  toRenderSpec,
} from './schemas.js'

const MIME_MAP: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export interface HttpServerDeps {
  engine: RenderEngine
  templates: TemplateRegistry
  logger: Logger
  version: string
  enableDocs: boolean
  apiKey?: string
}

function bearerMatches(authHeader: string | undefined, expected: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false
  const actual = authHeader.slice('Bearer '.length).trim()
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function wantsJson(accept: string | undefined): boolean {
  if (!accept) return false
  return accept.toLowerCase().includes('application/json')
}

function sendRenderOutcome(
  reply: FastifyReply,
  outcome: RenderOutcome,
  allowBinary: boolean,
  accept: string | undefined,
) {
  if (allowBinary && !wantsJson(accept)) {
    const page = outcome.pages[0]!
    return reply
      .header('Content-Type', MIME_MAP[page.format])
      .header('Content-Length', String(page.buffer.length))
      .header('X-Image-Width', String(page.width))
      .header('X-Image-Height', String(page.height))
      .header('X-Image-Format', page.format)
      .header('X-Render-Duration-Ms', String(outcome.durationMs))
      .header('X-Render-Cache', outcome.fromCache ? 'hit' : 'miss')
      .send(page.buffer)
  }

  return reply.type('application/json; charset=utf-8').send({
    mode: outcome.mode,
    pages: outcome.pages.map((page) => ({
      index: page.index,
      total: page.total,
      width: page.width,
      height: page.height,
      format: page.format,
      data: page.buffer.toString('base64'),
    })),
    truncated: outcome.truncated,
    durationMs: outcome.durationMs,
    fromCache: outcome.fromCache,
  })
}

export async function createHttpServer(deps: HttpServerDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: deps.logger.child({ component: 'http' }) as FastifyBaseLogger,
    bodyLimit: 12 * 1024 * 1024,
  })

  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)

  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: 'Zfolio API',
        description: '面向 IM 与第三方应用的可定制 Markdown 转图片渲染服务',
        version: deps.version,
      },
      tags: [
        { name: 'Render', description: 'Markdown 图片渲染' },
        { name: 'CodeSnap', description: 'CodeSnap 风格代码卡片渲染' },
        { name: 'HTML', description: '自定义 HTML/CSS 卡片渲染' },
        { name: 'Catalog', description: '模板、配色与代码预设目录' },
      ],
    },
    transform: jsonSchemaTransform,
  })

  if (deps.enableDocs) {
    await app.register(fastifySwaggerUi, {
      routePrefix: '/docs',
      uiConfig: {
        docExpansion: 'list',
        deepLinking: true,
      },
    })
  }

  if (deps.apiKey) {
    const expectedKey = deps.apiKey
    app.addHook('onRequest', async (req) => {
      if (!req.url.startsWith('/v1/')) return
      if (!bearerMatches(req.headers.authorization, expectedKey)) {
        throw unauthorized()
      }
    })
  }

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      const message = err.validation
        .map((issue) => `${issue.instancePath || 'body'} ${issue.message ?? '参数不合法'}`)
        .join('；')
      return reply
        .code(400)
        .type('application/json; charset=utf-8')
        .send({
          code: 'INVALID_REQUEST',
          message,
        })
    }

    if (err instanceof ZfolioError) {
      if (err.status >= 500) {
        req.log.error({ err, code: err.code }, '渲染请求处理失败')
      }
      return reply
        .code(err.status)
        .type('application/json; charset=utf-8')
        .send({
          code: err.code,
          message: err.message,
        })
    }

    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500
    if (status >= 500) {
      req.log.error({ err }, '未预期的服务错误')
    }
    return reply
      .code(status)
      .type('application/json; charset=utf-8')
      .send({
        code: status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST',
        message: status >= 500 ? '服务内部错误' : err.message,
      })
  })

  const typed = app.withTypeProvider<ZodTypeProvider>()

  typed.get(
    '/openapi.json',
    {
      schema: { hide: true },
    },
    async () => app.swagger(),
  )

  typed.get(
    '/v1/templates',
    {
      schema: {
        tags: ['Catalog'],
        summary: '列出所有已加载的模板',
        response: {
          200: TemplatesResponseSchema,
        },
      },
    },
    async () => ({
      defaultTemplate: deps.templates.defaultName(),
      templates: deps.templates.list().map((tpl) => ({
        name: tpl.manifest.name,
        description: tpl.manifest.description,
        source: tpl.source,
        general: tpl.manifest.general,
        defaultPalette: tpl.manifest.defaultPalette,
        defaults: tpl.manifest.defaults,
        slots: tpl.manifest.slots,
      })),
    }),
  )

  typed.get(
    '/v1/palettes',
    {
      schema: {
        tags: ['Catalog'],
        summary: '列出所有内置配色方案',
        response: {
          200: PalettesResponseSchema,
        },
      },
    },
    async () => ({
      palettes: listPalettes().map((p) => ({
        name: p.name,
        description: p.description,
        isDark: p.isDark,
        shikiTheme: p.shikiTheme,
        mermaidTheme: p.mermaidTheme,
      })),
    }),
  )

  typed.post(
    '/v1/render',
    {
      schema: {
        tags: ['Render'],
        summary: '同步将 Markdown 渲染为单图或分页多图',
        description:
          '单图模式默认返回图片二进制字节（元数据位于响应头），若请求头包含 Accept: application/json 或采用分页模式，则返回 JSON（含 base64 图片数据与分页元数据）。',
        body: RenderRequestSchema,
      },
    },
    async (req, reply) => {
      const spec = toRenderSpec(req.body)
      const outcome = await deps.engine.render(spec)

      req.log.info(
        {
          mode: outcome.mode,
          template: spec.template ?? deps.templates.defaultName(),
          palette: spec.palette,
          pages: outcome.pages.length,
          truncated: outcome.truncated,
          format: spec.output.format,
          durationMs: outcome.durationMs,
          fromCache: outcome.fromCache,
        },
        '渲染完成',
      )

      return sendRenderOutcome(reply, outcome, spec.output.mode === 'single', req.headers.accept)
    },
  )

  typed.get(
    '/v1/code/presets',
    {
      schema: {
        tags: ['Catalog'],
        summary: '列出 CodeSnap 风格代码渲染的内置背景、窗口样式与推荐主题',
        response: {
          200: CodePresetsResponseSchema,
        },
      },
    },
    async () => ({
      defaultTheme: 'one-dark-pro',
      defaultBackdrop: 'aurora',
      windowStyles: [...WINDOW_STYLES],
      themes: [...CURATED_CODE_THEMES],
      backdrops: listBackdrops().map((b) => ({
        name: b.name,
        description: b.description,
        css: b.css,
        transparent: Boolean(b.transparent),
      })),
    }),
  )

  typed.post(
    '/v1/code',
    {
      schema: {
        tags: ['CodeSnap'],
        summary: '将代码片段渲染为 CodeSnap 风格卡片图片',
        description:
          '支持任意 Shiki 内置 VS Code 主题与语言、渐变或透明背景、窗口样式、行号、起始行号、行高亮/聚焦与 Diff 标记。默认返回图片二进制，带 Accept: application/json 返回 JSON。',
        body: CodeSnapRequestSchema,
      },
    },
    async (req, reply) => {
      const spec = toCodeSnapSpec(req.body)
      const outcome = await deps.engine.renderCode(spec)
      const page = outcome.pages[0]!

      req.log.info(
        {
          language: spec.language,
          theme: spec.theme,
          backdrop: spec.backdrop,
          format: page.format,
          width: page.width,
          height: page.height,
          durationMs: outcome.durationMs,
          fromCache: outcome.fromCache,
        },
        '代码卡片渲染完成',
      )

      return sendRenderOutcome(reply, outcome, true, req.headers.accept)
    },
  )

  typed.post(
    '/v1/html',
    {
      schema: {
        tags: ['HTML'],
        summary: '将自定义 HTML / CSS 渲染为图片',
        description:
          '支持 HTML 片段或完整文档，自动恢复 headless_shell 基础块级排版，支持固定宽高或内容自适应、指定 CSS 选择器截图、透明 PNG 与 asset:// 内联资源，始终禁用页面脚本执行，外链图片受 SSRF 校验保护。',
        body: HtmlRenderRequestSchema,
      },
    },
    async (req, reply) => {
      const spec = toHtmlRenderSpec(req.body)
      const outcome = await deps.engine.renderHtml(spec)
      const page = outcome.pages[0]!

      req.log.info(
        {
          width: page.width,
          height: page.height,
          format: page.format,
          transparent: spec.transparent,
          durationMs: outcome.durationMs,
          fromCache: outcome.fromCache,
        },
        'HTML 渲染完成',
      )

      return sendRenderOutcome(reply, outcome, true, req.headers.accept)
    },
  )

  return app
}
