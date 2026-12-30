import MarkdownIt, { type PluginSimple } from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { katex } from '@mdit/plugin-katex'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import sub from 'markdown-it-sub'
import sup from 'markdown-it-sup'
import mark from 'markdown-it-mark'
import { escapeHtml } from '../domain/html-escape.js'
import type { MarkdownFeatures } from '../domain/types.js'
import { calloutPlugin } from './callout.js'
import { cjkStrongPlugin } from './cjk-emphasis.js'
import { parseFenceMeta, renderMarkdownCodeBlock } from './code-fence.js'
import { deflistPlugin } from './deflist.js'
import type { CodeHighlighter } from './highlighter.js'
import { htmlTablePlugin } from './html-table.js'
import { safeInlineHtmlPlugin } from './inline-html.js'
import { insPlugin } from './ins.js'
import { latexBracketMathPlugin } from './latex-math.js'
import { extractStandaloneSvg, inlineSvgPlugin, sanitizeSvg } from './svg.js'

export const MERMAID_CLASS = 'zf-mermaid'
export const ECHARTS_CLASS = 'zf-echarts'
export const INLINE_ASSET_ORIGIN = 'https://zfolio.local/inline/'

export function buildInlineAssetPrefix(scope?: string): string {
  return scope ? `${INLINE_ASSET_ORIGIN}${encodeURIComponent(scope)}/` : INLINE_ASSET_ORIGIN
}

export function resolveAssetKey(
  rawSrc: string,
  assetKeys: ReadonlySet<string>,
): string | null {
  const stripped = rawSrc.startsWith('asset://') ? rawSrc.slice('asset://'.length) : rawSrc
  if (assetKeys.has(stripped)) {
    return stripped
  }
  if (stripped.includes('%')) {
    try {
      const decoded = decodeURIComponent(stripped)
      if (assetKeys.has(decoded)) {
        return decoded
      }
    } catch {
      return null
    }
  }
  return null
}

export interface ParsedMarkdown {
  html: string
  features: MarkdownFeatures
}

export interface RenderEnv {
  features: MarkdownFeatures
  assetKeys: Set<string>
  inlineAssetPrefix: string
  svgCount: number
  shikiTheme: string
}

const SPECIAL_FENCE_LANGS = new Set(['mermaid', 'echarts', 'chart', 'svg', 'math'])

interface FenceCode {
  lang: string
  code: string
}

function collectFences(tokens: readonly Token[], fences: FenceCode[] = []): FenceCode[] {
  for (const token of tokens) {
    if (token.type === 'fence' && token.info) {
      const lang = parseFenceMeta(token.info).lang
      if (lang && !SPECIAL_FENCE_LANGS.has(lang)) {
        fences.push({ lang, code: token.content })
      }
    }
    if (token.children && token.children.length > 0) {
      collectFences(token.children, fences)
    }
  }
  return fences
}

export class MarkdownPipeline {
  private readonly highlighter: CodeHighlighter
  private instance: MarkdownIt | null = null
  private building: Promise<MarkdownIt> | null = null

  constructor(highlighter: CodeHighlighter) {
    this.highlighter = highlighter
  }

  async warmup(shikiThemes: readonly string[]): Promise<void> {
    const unique = [...new Set(shikiThemes)]
    await Promise.all([
      this.getInstance(),
      ...unique.map((theme) => this.highlighter.ensureTheme(theme)),
    ])
  }

  async render(
    markdown: string,
    shikiTheme: string,
    assets: Record<string, string>,
    inlineAssetScope?: string,
  ): Promise<ParsedMarkdown> {
    const [md] = await Promise.all([
      this.getInstance(),
      this.highlighter.ensureTheme(shikiTheme),
    ])
    const env: RenderEnv = {
      features: { math: false, mermaid: false, echarts: false },
      assetKeys: new Set(Object.keys(assets)),
      inlineAssetPrefix: buildInlineAssetPrefix(inlineAssetScope),
      svgCount: 0,
      shikiTheme,
    }
    const tokens = md.parse(markdown, env)
    await Promise.all(
      collectFences(tokens).map(({ lang, code }) => this.highlighter.ensureLangsForCode(lang, code)),
    )
    const html = md.renderer.render(tokens, md.options, env)
    if (html.includes('class="katex')) {
      env.features.math = true
    }
    return { html, features: env.features }
  }

  private async getInstance(): Promise<MarkdownIt> {
    if (this.instance) return this.instance
    if (this.building) return this.building

    this.building = this.buildInstance()
      .then((md) => {
        this.instance = md
        this.building = null
        return md
      })
      .catch((err) => {
        this.building = null
        throw err
      })

    return this.building
  }

  private async buildInstance(): Promise<MarkdownIt> {
    const hl = await this.highlighter.get()

    const md = new MarkdownIt({
      html: false,
      linkify: true,
      typographer: false,
      breaks: false,
    })

    md.renderer.rules.fence = (tokens, idx, _options, env) => {
      const token = tokens[idx]
      const rawInfo = token?.info ?? ''
      const lang = parseFenceMeta(rawInfo).lang
      const renderEnv = env as RenderEnv | undefined

      if (lang === 'mermaid') {
        if (renderEnv) renderEnv.features.mermaid = true
        return `<figure class="zf-diagram"><pre class="${MERMAID_CLASS}">${escapeHtml(token?.content ?? '')}</pre></figure>\n`
      }

      if (lang === 'echarts' || lang === 'chart') {
        if (renderEnv) renderEnv.features.echarts = true
        return `<figure class="zf-diagram"><pre class="${ECHARTS_CLASS}">${escapeHtml(token?.content ?? '')}</pre></figure>\n`
      }

      if (lang === 'svg' || lang === 'xml' || lang === 'html') {
        const extracted = extractStandaloneSvg(token?.content ?? '')
        if (extracted) {
          const seq = renderEnv ? renderEnv.svgCount++ : 0
          const sanitized = sanitizeSvg(extracted, {
            idPrefix: `zf-svg-${seq}-`,
            assetKeys: renderEnv?.assetKeys,
            inlineAssetPrefix: renderEnv?.inlineAssetPrefix,
          })
          if (sanitized) {
            return `<figure class="zf-svg">${sanitized}</figure>\n`
          }
        }
      }

      return renderMarkdownCodeBlock(
        hl,
        renderEnv?.shikiTheme ?? 'github-light',
        token?.content ?? '',
        rawInfo,
      )
    }

    const defaultImage = md.renderer.rules.image
    md.renderer.rules.image = (tokens, idx, options, env, self) => {
      const token = tokens[idx]
      const renderEnv = env as RenderEnv | undefined
      if (token && renderEnv && renderEnv.assetKeys.size > 0) {
        const src = token.attrGet('src')
        if (src) {
          const matchedKey = resolveAssetKey(src, renderEnv.assetKeys)
          if (matchedKey !== null) {
            token.attrSet('src', `${renderEnv.inlineAssetPrefix}${encodeURIComponent(matchedKey)}`)
          }
        }
      }
      return defaultImage
        ? defaultImage.call(self, tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options)
    }

    // strict 默认为 warn，会对公式里的每个中文字符输出一次 console.warn；排版结果与 ignore 相同。
    md.use(katex, { mhchem: true, mathFence: true, strict: 'ignore' })
    md.use(latexBracketMathPlugin)
    md.use(cjkStrongPlugin)
    md.use(insPlugin)
    md.use(inlineSvgPlugin)
    md.use(safeInlineHtmlPlugin)
    md.use(htmlTablePlugin)
    md.use(calloutPlugin)
    md.use(deflistPlugin)
    md.use(footnote as unknown as PluginSimple)
    md.use(taskLists, { enabled: false, label: false })
    md.use(sub)
    md.use(sup)
    md.use(mark)

    return md
  }
}
