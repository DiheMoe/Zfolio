import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { templateNotFound } from '../domain/errors.js'
import { hasPalette } from '../domain/palettes.js'
import type { LoadedTemplate, TemplateManifest } from '../domain/types.js'

const TemplateManifestSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/, '模板名称只允许小写字母、数字和连字符'),
  description: z.string().min(1).max(200),
  general: z.boolean().default(false),
  defaultPalette: z.string().min(1),
  defaults: z.object({
    width: z.number().int().min(320).max(2000),
    padding: z.number().int().min(0).max(160),
    fontSize: z.number().min(11).max(28),
    lineHeight: z.number().min(1.1).max(2.4),
    borderRadius: z.number().int().min(0).max(48),
  }),
  slots: z.array(z.string().min(1)).default([]),
})

function loadSingleTemplate(dir: string, source: 'builtin' | 'external'): LoadedTemplate {
  const manifestPath = join(dir, 'template.json')
  const layoutPath = join(dir, 'layout.html')
  const stylePath = join(dir, 'style.css')

  for (const file of [manifestPath, layoutPath, stylePath]) {
    if (!existsSync(file)) {
      throw new Error(`模板目录 ${dir} 缺少必要文件：${file}`)
    }
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    throw new Error(`解析模板清单失败 ${manifestPath}：${err instanceof Error ? err.message : String(err)}`)
  }

  const parsed = TemplateManifestSchema.safeParse(parsedJson)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}：${issue.message}`)
      .join('；')
    throw new Error(`模板清单校验失败 ${manifestPath}：${detail}`)
  }

  const manifest: TemplateManifest = parsed.data
  if (!hasPalette(manifest.defaultPalette)) {
    throw new Error(`模板 ${manifest.name} 引用了未知默认配色 ${manifest.defaultPalette}`)
  }

  const layoutHtml = readFileSync(layoutPath, 'utf8')
  if (!layoutHtml.includes('{{body}}')) {
    throw new Error(`模板 ${manifest.name} 的 layout.html 必须包含 {{body}} 占位符`)
  }

  const styleCss = readFileSync(stylePath, 'utf8')
  return { manifest, layoutHtml, styleCss, source }
}

function scanDirectory(rootDir: string, source: 'builtin' | 'external'): LoadedTemplate[] {
  if (!existsSync(rootDir)) {
    const label = source === 'builtin' ? '内置' : '外部'
    throw new Error(`${label}模板目录不存在：${rootDir}`)
  }

  const entries = readdirSync(rootDir, { withFileTypes: true })
  const templates: LoadedTemplate[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    templates.push(loadSingleTemplate(join(rootDir, entry.name), source))
  }
  return templates
}

export class TemplateRegistry {
  private readonly templates = new Map<string, LoadedTemplate>()

  constructor(builtinDir: string, externalDir?: string) {
    for (const tpl of scanDirectory(builtinDir, 'builtin')) {
      this.templates.set(tpl.manifest.name, tpl)
    }
    if (externalDir) {
      for (const tpl of scanDirectory(externalDir, 'external')) {
        this.templates.set(tpl.manifest.name, tpl)
      }
    }
    if (this.templates.size === 0) {
      throw new Error('未加载到任何可用模板')
    }
  }

  get(name: string): LoadedTemplate {
    const tpl = this.templates.get(name)
    if (!tpl) {
      throw templateNotFound(name)
    }
    return tpl
  }

  list(): LoadedTemplate[] {
    return [...this.templates.values()].sort((a, b) =>
      a.manifest.name.localeCompare(b.manifest.name),
    )
  }

  defaultName(): string {
    if (this.templates.has('brief')) return 'brief'
    return this.templates.values().next().value!.manifest.name
  }
}
