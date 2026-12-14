import { z } from 'zod'
import { WINDOW_STYLES, type CodeSnapSpec } from '../codesnap/presets.js'
import {
  IMAGE_FORMATS,
  OUTPUT_MODES,
  SPLIT_MODES,
  WIDTH_PRESETS,
  type RenderSpec,
} from '../domain/types.js'
import { validateQrUrl } from '../domain/validation.js'
import type { HtmlRenderSpec } from '../html/composer.js'

const MAX_MARKDOWN_LENGTH = 500_000
const MAX_HTML_LENGTH = 500_000
const MAX_CODE_LENGTH = 200_000
const MAX_CUSTOM_CSS_LENGTH = 50_000
const MAX_ASSETS_COUNT = 20

const MAX_LINE_NUMBER = 100_000

const LineRangeItemSchema = z.union([
  z.number().int().min(1).max(MAX_LINE_NUMBER),
  z
    .string()
    .regex(/^\d{1,6}(?:-\d{1,6})?$/, '行号格式应为单个数字或 "起-止" 区间，例如 "3-5"')
    .refine((val) => {
      const [startStr, endStr] = val.split('-')
      const start = Number.parseInt(startStr!, 10)
      const end = endStr ? Number.parseInt(endStr, 10) : start
      return start >= 1 && start <= MAX_LINE_NUMBER && end >= start && end <= MAX_LINE_NUMBER
    }, `行号必须在 1 到 ${MAX_LINE_NUMBER} 之间且起始行不能大于结束行`),
])

function expandLineRanges(items: readonly (number | string)[]): number[] {
  const result = new Set<number>()
  for (const item of items) {
    if (typeof item === 'number') {
      result.add(item)
      continue
    }
    const [startStr, endStr] = item.split('-')
    const start = Number.parseInt(startStr!, 10)
    const end = endStr ? Number.parseInt(endStr, 10) : start
    const cappedEnd = Math.min(end, start + 500, MAX_LINE_NUMBER)
    for (let n = start; n <= cappedEnd; n++) {
      result.add(n)
    }
  }
  return [...result].sort((a, b) => a - b)
}

const QrUrlSchema = z.string().superRefine((val, ctx) => {
  const err = validateQrUrl(val)
  if (err) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: err })
  }
})

const QrCodeSchema = z.union([
  QrUrlSchema,
  z.object({
    url: QrUrlSchema,
    label: z.string().max(80).optional(),
  }),
])

export const MetaSchema = z
  .object({
    title: z.string().max(200).optional(),
    subtitle: z.string().max(400).optional(),
    badge: z.string().max(64).optional(),
    tags: z.array(z.string().min(1).max(40)).max(12).optional(),
    author: z.string().max(120).optional(),
    footer: z.string().max(240).optional(),
    timestamp: z.string().max(80).optional(),
    watermark: z.string().max(80).optional(),
    qrcode: QrCodeSchema.optional(),
  })
  .default({})

export const StyleOverridesSchema = z
  .object({
    preset: z.enum(WIDTH_PRESETS).optional(),
    width: z.number().int().min(320).max(2000).optional(),
    padding: z.number().int().min(0).max(160).optional(),
    accent: z.string().max(64).optional(),
    background: z.string().max(256).optional(),
    fontFamily: z.string().max(256).optional(),
    codeFontFamily: z.string().max(256).optional(),
    fontSize: z.number().min(11).max(28).optional(),
    lineHeight: z.number().min(1.1).max(2.4).optional(),
    borderRadius: z.number().int().min(0).max(48).optional(),
    codeWrap: z.boolean().optional(),
    customCss: z.string().max(MAX_CUSTOM_CSS_LENGTH).optional(),
  })
  .default({})

const AssetsSchema = z
  .record(z.string().min(1).max(128), z.string().max(8_000_000))
  .refine((obj) => Object.keys(obj).length <= MAX_ASSETS_COUNT, {
    message: `内联资源数量不能超过 ${MAX_ASSETS_COUNT} 个`,
  })
  .default({})

const BaseOutputFields = {
  format: z.enum(IMAGE_FORMATS).default('png'),
  scale: z.number().int().min(1).max(3).default(3),
  quality: z.number().int().min(1).max(100).default(90),
  compress: z.boolean().default(false),
}

export const OutputOptionsSchema = z
  .object({
    ...BaseOutputFields,
    mode: z.enum(OUTPUT_MODES).default('single'),
    maxHeight: z.number().int().min(500).max(32_000).default(16_000),
    autoPaginateHeight: z.number().int().min(600).max(16_000).default(3200),
    pageHeight: z.number().int().min(480).max(4000).default(1400),
    splitBy: z.enum(SPLIT_MODES).default('auto'),
    maxPages: z.number().int().min(1).max(20).default(10),
  })
  .default({})

export const RenderRequestSchema = z.object({
  markdown: z
    .string()
    .min(1, 'markdown 不能为空')
    .max(MAX_MARKDOWN_LENGTH, `markdown 长度不能超过 ${MAX_MARKDOWN_LENGTH} 字符`),
  template: z.string().min(1).max(64).optional(),
  palette: z.string().min(1).max(64).optional(),
  parseFrontmatter: z.boolean().default(true),
  meta: MetaSchema,
  style: StyleOverridesSchema,
  output: OutputOptionsSchema,
  assets: AssetsSchema,
})

export type RenderRequestBody = z.infer<typeof RenderRequestSchema>

export function toRenderSpec(body: RenderRequestBody): RenderSpec {
  const qrcode =
    typeof body.meta.qrcode === 'string'
      ? { url: body.meta.qrcode }
      : body.meta.qrcode
  return {
    markdown: body.markdown,
    template: body.template,
    palette: body.palette,
    parseFrontmatter: body.parseFrontmatter,
    meta: {
      ...body.meta,
      qrcode,
    },
    style: body.style,
    output: body.output,
    assets: body.assets,
  }
}

export const TemplateItemSchema = z.object({
  name: z.string(),
  description: z.string(),
  source: z.enum(['builtin', 'external']),
  general: z.boolean(),
  defaultPalette: z.string(),
  defaults: z.object({
    width: z.number().int(),
    padding: z.number().int(),
    fontSize: z.number(),
    lineHeight: z.number(),
    borderRadius: z.number().int(),
  }),
  slots: z.array(z.string()),
})

export const TemplatesResponseSchema = z.object({
  defaultTemplate: z.string(),
  templates: z.array(TemplateItemSchema),
})

export const PaletteItemSchema = z.object({
  name: z.string(),
  description: z.string(),
  isDark: z.boolean(),
  shikiTheme: z.string(),
  mermaidTheme: z.enum(['default', 'dark', 'neutral']),
})

export const PalettesResponseSchema = z.object({
  palettes: z.array(PaletteItemSchema),
})

export const CodeSnapStyleSchema = z
  .object({
    fontSize: z.number().min(11).max(28).default(15),
    lineHeight: z.number().min(1.2).max(2.4).default(1.65),
    paddingX: z.number().int().min(0).max(160).default(48),
    paddingY: z.number().int().min(0).max(160).default(44),
    width: z.number().int().min(320).max(2000).optional(),
    maxWidth: z.number().int().min(400).max(2000).default(1040),
    borderRadius: z.number().int().min(0).max(32).default(14),
    codeWrap: z.boolean().default(true),
    shadow: z.boolean().default(true),
  })
  .default({})

export const CodeSnapOutputSchema = z.object(BaseOutputFields).default({})

export const CodeSnapRequestSchema = z.object({
  code: z
    .string()
    .min(1, 'code 不能为空')
    .max(MAX_CODE_LENGTH, `code 长度不能超过 ${MAX_CODE_LENGTH} 字符`),
  language: z.string().max(48).default('plaintext'),
  filename: z.string().max(160).optional(),
  theme: z.string().min(1).max(64).default('one-dark-pro'),
  backdrop: z.string().min(1).max(256).default('aurora'),
  windowStyle: z.enum(WINDOW_STYLES).default('macos'),
  lineNumbers: z.boolean().default(true),
  startLine: z.number().int().min(1).max(100_000).default(1),
  highlightLines: z.array(LineRangeItemSchema).max(200).default([]),
  addedLines: z.array(LineRangeItemSchema).max(200).default([]),
  removedLines: z.array(LineRangeItemSchema).max(200).default([]),
  dimUnhighlighted: z.boolean().default(false),
  watermark: z.string().max(120).optional(),
  style: CodeSnapStyleSchema,
  output: CodeSnapOutputSchema,
})

export type CodeSnapRequestBody = z.infer<typeof CodeSnapRequestSchema>

export function toCodeSnapSpec(body: CodeSnapRequestBody): CodeSnapSpec {
  return {
    code: body.code,
    language: body.language,
    filename: body.filename,
    theme: body.theme,
    backdrop: body.backdrop,
    windowStyle: body.windowStyle,
    lineNumbers: body.lineNumbers,
    startLine: body.startLine,
    highlightLines: expandLineRanges(body.highlightLines),
    addedLines: expandLineRanges(body.addedLines),
    removedLines: expandLineRanges(body.removedLines),
    dimUnhighlighted: body.dimUnhighlighted,
    codeWrap: body.style.codeWrap,
    fontSize: body.style.fontSize,
    lineHeight: body.style.lineHeight,
    paddingX: body.style.paddingX,
    paddingY: body.style.paddingY,
    width: body.style.width,
    maxWidth: body.style.maxWidth,
    borderRadius: body.style.borderRadius,
    shadow: body.style.shadow,
    watermark: body.watermark,
    format: body.output.format,
    scale: body.output.scale,
    quality: body.output.quality,
    compress: body.output.compress,
  }
}

export const CodePresetsResponseSchema = z.object({
  defaultTheme: z.string(),
  defaultBackdrop: z.string(),
  windowStyles: z.array(z.enum(WINDOW_STYLES)),
  themes: z.array(z.string()),
  backdrops: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      css: z.string(),
      transparent: z.boolean(),
    }),
  ),
})

export const HtmlOutputSchema = z
  .object({
    ...BaseOutputFields,
    maxHeight: z.number().int().min(200).max(32_000).default(16_000),
  })
  .default({})

export const HtmlRenderRequestSchema = z.object({
  html: z
    .string()
    .min(1, 'html 不能为空')
    .max(MAX_HTML_LENGTH, `html 长度不能超过 ${MAX_HTML_LENGTH} 字符`),
  css: z.string().max(MAX_CUSTOM_CSS_LENGTH).optional(),
  width: z.number().int().min(100).max(2400).default(800),
  height: z.number().int().min(100).max(4000).optional(),
  selector: z.string().min(1).max(200).optional(),
  transparent: z.boolean().default(false),
  assets: AssetsSchema,
  output: HtmlOutputSchema,
})

export type HtmlRenderRequestBody = z.infer<typeof HtmlRenderRequestSchema>

export function toHtmlRenderSpec(body: HtmlRenderRequestBody): HtmlRenderSpec {
  return {
    html: body.html,
    css: body.css,
    width: body.width,
    height: body.height,
    selector: body.selector,
    transparent: body.transparent,
    assets: body.assets,
    format: body.output.format,
    scale: body.output.scale,
    quality: body.output.quality,
    compress: body.output.compress,
    maxHeight: body.output.maxHeight,
  }
}
