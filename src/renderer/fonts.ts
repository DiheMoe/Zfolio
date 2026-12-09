import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join, basename } from 'node:path'
import { VIRTUAL_ASSET_ORIGIN } from '../template/composer.js'

interface FontFormatMeta {
  mime: string
  cssFormat: string
}

const FONT_FORMATS: Record<string, FontFormatMeta> = {
  '.woff2': { mime: 'font/woff2', cssFormat: 'woff2' },
  '.woff': { mime: 'font/woff', cssFormat: 'woff' },
  '.ttf': { mime: 'font/ttf', cssFormat: 'truetype' },
  '.otf': { mime: 'font/otf', cssFormat: 'opentype' },
}

export interface LoadedFont {
  filename: string
  family: string
  weight: string
  style: 'normal' | 'italic'
  mime: string
  cssFormat: string
  body: Buffer
}

function inferFontMeta(filename: string): { family: string; weight: string; style: 'normal' | 'italic' } {
  const stem = basename(filename, extname(filename))
  const parts = stem.split(/[-_]/)
  const last = (parts[parts.length - 1] ?? '').toLowerCase()

  let weight = '400'
  let style: 'normal' | 'italic' = 'normal'
  let trimLast = false

  if (last.includes('italic')) {
    style = 'italic'
    trimLast = true
  }

  const weightTable: Record<string, string> = {
    thin: '100',
    extralight: '200',
    light: '300',
    regular: '400',
    normal: '400',
    medium: '500',
    semibold: '600',
    demibold: '600',
    bold: '700',
    extrabold: '800',
    black: '900',
  }

  for (const [key, val] of Object.entries(weightTable)) {
    if (last === key || last === `${key}italic`) {
      weight = val
      trimLast = true
      break
    }
  }

  const familyParts = trimLast && parts.length > 1 ? parts.slice(0, -1) : parts
  const family = familyParts.join(' ').trim()

  return { family: family || stem, weight, style }
}

export class FontRegistry {
  private readonly files = new Map<string, LoadedFont>()
  readonly css: string
  readonly families: readonly string[]

  constructor(fontsDir?: string) {
    if (!fontsDir) {
      this.css = ''
      this.families = []
      return
    }
    if (!existsSync(fontsDir)) {
      throw new Error(`自定义字体目录不存在：${fontsDir}`)
    }

    const entries = readdirSync(fontsDir, { withFileTypes: true })
    const rules: string[] = []
    const familySet = new Set<string>()

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue
      const ext = extname(entry.name).toLowerCase()
      const fmt = FONT_FORMATS[ext]
      if (!fmt) continue

      const meta = inferFontMeta(entry.name)
      const body = readFileSync(join(fontsDir, entry.name))
      const font: LoadedFont = {
        filename: entry.name,
        family: meta.family,
        weight: meta.weight,
        style: meta.style,
        mime: fmt.mime,
        cssFormat: fmt.cssFormat,
        body,
      }
      this.files.set(entry.name, font)
      familySet.add(font.family)

      const url = `${VIRTUAL_ASSET_ORIGIN}/fonts/${encodeURIComponent(font.filename)}`
      rules.push(
        `@font-face { font-family: ${JSON.stringify(font.family)}; src: url("${url}") format("${font.cssFormat}"); font-weight: ${font.weight}; font-style: ${font.style}; font-display: block; }`,
      )
    }

    this.css = rules.join('\n')
    this.families = [...familySet].sort()
  }

  resolve(filename: string): { body: Buffer; contentType: string } | null {
    const font = this.files.get(filename)
    if (!font) return null
    return { body: font.body, contentType: font.mime }
  }
}
