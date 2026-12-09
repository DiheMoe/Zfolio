import { parse as parseYaml } from 'yaml'
import type { RenderMeta } from '../domain/types.js'

export interface FrontmatterResult {
  body: string
  template?: string
  palette?: string
  meta: RenderMeta
}

const FRONTMATTER_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 16).replace('T', ' ')
  }
  return undefined
}

function asTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tags = value
    .map((item) => asString(item))
    .filter((item): item is string => item !== undefined)
  return tags.length > 0 ? tags : undefined
}

export function extractFrontmatter(markdown: string): FrontmatterResult {
  const match = FRONTMATTER_RE.exec(markdown)
  if (!match?.[1]) {
    return { body: markdown, meta: {} }
  }

  let parsed: unknown
  try {
    parsed = parseYaml(match[1])
  } catch {
    return { body: markdown, meta: {} }
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { body: markdown, meta: {} }
  }

  const record = parsed as Record<string, unknown>
  let qrcode: RenderMeta['qrcode']
  if (typeof record.qrcode === 'string' && record.qrcode.trim().length > 0) {
    qrcode = { url: record.qrcode.trim() }
  } else if (
    record.qrcode !== null &&
    typeof record.qrcode === 'object' &&
    !Array.isArray(record.qrcode)
  ) {
    const qrObj = record.qrcode as Record<string, unknown>
    const url = asString(qrObj.url)
    if (url) {
      qrcode = { url, label: asString(qrObj.label) }
    }
  }

  const meta: RenderMeta = {
    title: asString(record.title),
    subtitle: asString(record.subtitle),
    badge: asString(record.badge),
    tags: asTags(record.tags),
    author: asString(record.author),
    footer: asString(record.footer),
    timestamp: asString(record.timestamp ?? record.date),
    watermark: asString(record.watermark),
    qrcode,
  }

  return {
    body: markdown.slice(match[0].length),
    template: asString(record.template),
    palette: asString(record.palette),
    meta,
  }
}
