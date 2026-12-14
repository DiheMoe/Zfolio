import type { FastifyDynamicSwaggerOptions } from '@fastify/swagger'
import { jsonSchemaTransform } from 'fastify-type-provider-zod'

const ERROR_RESPONSE_CONTENT = {
  'application/json': {
    schema: { $ref: '#/components/schemas/ErrorResponse' },
  },
}

const RENDER_ENDPOINT_RESPONSES = {
  '200': {
    description: '单图模式默认返回图片二进制；带 Accept: application/json 或分页模式返回 JSON',
    headers: {
      'X-Image-Width': {
        description: '输出图片宽度（像素，仅二进制响应）',
        schema: { type: 'integer' },
      },
      'X-Image-Height': {
        description: '输出图片高度（像素，仅二进制响应）',
        schema: { type: 'integer' },
      },
      'X-Image-Format': {
        description: '图片格式（仅二进制响应）',
        schema: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
      },
      'X-Render-Duration-Ms': {
        description: '渲染耗时（毫秒，仅二进制响应）',
        schema: { type: 'integer' },
      },
      'X-Render-Cache': {
        description: '缓存命中状态（仅二进制响应）',
        schema: { type: 'string', enum: ['hit', 'miss'] },
      },
    },
    content: {
      'image/png': { schema: { type: 'string', format: 'binary' } },
      'image/jpeg': { schema: { type: 'string', format: 'binary' } },
      'image/webp': { schema: { type: 'string', format: 'binary' } },
      'application/json': {
        schema: { $ref: '#/components/schemas/RenderJsonResponse' },
      },
    },
  },
  '400': { description: '请求参数无效', content: ERROR_RESPONSE_CONTENT },
  '401': { description: '缺少或无效的 API Key', content: ERROR_RESPONSE_CONTENT },
  '404': { description: '模板或配色不存在', content: ERROR_RESPONSE_CONTENT },
  '422': { description: '渲染内容高度超出限制', content: ERROR_RESPONSE_CONTENT },
  '500': { description: '渲染失败或服务内部错误', content: ERROR_RESPONSE_CONTENT },
  '503': { description: '服务过载，排队队列已满', content: ERROR_RESPONSE_CONTENT },
  '504': { description: '渲染超时', content: ERROR_RESPONSE_CONTENT },
}

const RENDER_PATHS = ['/v1/render', '/v1/code', '/v1/html'] as const

export function buildSwaggerOptions(version: string): FastifyDynamicSwaggerOptions {
  return {
    openapi: {
      info: {
        title: 'Zfolio API',
        description: '面向 IM 与第三方应用的可定制 Markdown 转图片渲染服务',
        version,
      },
      tags: [
        { name: 'Render', description: 'Markdown 图片渲染' },
        { name: 'CodeSnap', description: 'CodeSnap 风格代码卡片渲染' },
        { name: 'HTML', description: '自定义 HTML/CSS 卡片渲染' },
        { name: 'Catalog', description: '模板、配色与代码预设目录' },
      ],
      components: {
        schemas: {
          RenderPage: {
            type: 'object',
            required: ['index', 'total', 'width', 'height', 'format', 'data'],
            properties: {
              index: { type: 'integer', minimum: 1 },
              total: { type: 'integer', minimum: 1 },
              width: { type: 'integer', minimum: 1 },
              height: { type: 'integer', minimum: 1 },
              format: { type: 'string', enum: ['png', 'jpeg', 'webp'] },
              data: { type: 'string', description: 'Base64 编码的图片数据' },
            },
          },
          RenderJsonResponse: {
            type: 'object',
            required: ['mode', 'pages', 'truncated', 'durationMs', 'fromCache'],
            properties: {
              mode: { type: 'string', enum: ['single', 'paginate'] },
              pages: {
                type: 'array',
                items: { $ref: '#/components/schemas/RenderPage' },
              },
              truncated: { type: 'boolean' },
              durationMs: { type: 'integer', minimum: 0 },
              fromCache: { type: 'boolean' },
            },
          },
          ErrorResponse: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
      },
    },
    transform: jsonSchemaTransform,
    transformObject: (doc) => {
      if (!('openapiObject' in doc)) {
        return doc.swaggerObject
      }
      const paths = doc.openapiObject.paths as
        | Record<string, { post?: { responses?: Record<string, unknown> } }>
        | undefined
      if (paths) {
        for (const routePath of RENDER_PATHS) {
          const postOp = paths[routePath]?.post
          if (postOp) {
            postOp.responses = { ...RENDER_ENDPOINT_RESPONSES }
          }
        }
      }
      return doc.openapiObject
    },
  }
}
