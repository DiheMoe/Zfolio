import MarkdownIt, { type PluginSimple } from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { katex } from '@mdit/plugin-katex'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import sub from 'markdown-it-sub'
import sup from 'markdown-it-sup'
import mark from 'markdown-it-mark'
import type { BundledLanguage } from 'shiki'
import { escapeHtml } from '../domain/html-escape.js'
import type { MarkdownFeatures } from '../domain/types.js'
import { calloutPlugin } from './callout.js'
import { cjkStrongPlugin } from './cjk-emphasis.js'
import type { CodeHighlighter } from './highlighter.js'
import { safeInlineHtmlPlugin } from './inline-html.js'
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

function normalizeLang(info: string): string {
  const token = info.trim().split(/\s+/)[0] ?? ''
  return token.toLowerCase()
}

export interface RenderEnv {
  features: MarkdownFeatures
  assetKeys: Set<string>
  inlineAssetPrefix: string
  svgCount: number
}

const SPECIAL_FENCE_LANGS = new Set(['mermaid', 'echarts', 'chart', 'svg', 'math'])

function collectFenceLangsFromTokens(tokens: readonly Token[], langs = new Set<string>()): string[] {
  for (const token of tokens) {
    if (token.type === 'fence' && token.info) {
      const lang = normalizeLang(token.info)
      if (lang && !SPECIAL_FENCE_LANGS.has(lang)) {
        langs.add(lang)
      }
    }
    if (token.children && token.children.length > 0) {
      collectFenceLangsFromTokens(token.children, langs)
    }
  }
  return [...langs]
}

export class MarkdownPipeline {
  private readonly highlighter: CodeHighlighter
  private readonly instances = new Map<string, MarkdownIt>()
  private readonly building = new Map<string, Promise<MarkdownIt>>()

  constructor(highlighter: CodeHighlighter) {
    this.highlighter = highlighter
  }

  async warmup(shikiThemes: readonly string[]): Promise<void> {
    const unique = [...new Set(shikiThemes)]
    await Promise.all(unique.map((theme) => this.getInstance(theme)))
  }

  async render(
    markdown: string,
    shikiTheme: string,
    assets: Record<string, string>,
    inlineAssetScope?: string,
  ): Promise<ParsedMarkdown> {
    const md = await this.getInstance(shikiTheme)
    const env: RenderEnv = {
      features: { math: false, mermaid: false, echarts: false },
      assetKeys: new Set(Object.keys(assets)),
      inlineAssetPrefix: buildInlineAssetPrefix(inlineAssetScope),
      svgCount: 0,
    }
    const tokens = md.parse(markdown, env)
    const fenceLangs = collectFenceLangsFromTokens(tokens)
    if (fenceLangs.length > 0) {
      await Promise.all(fenceLangs.map((lang) => this.highlighter.ensureLang(lang)))
    }
    const html = md.renderer.render(tokens, md.options, env)
    if (html.includes('class="katex')) {
      env.features.math = true
    }
    return { html, features: env.features }
  }

  private async getInstance(shikiTheme: string): Promise<MarkdownIt> {
    const cached = this.instances.get(shikiTheme)
    if (cached) return cached

    const inflight = this.building.get(shikiTheme)
    if (inflight) return inflight

    const promise = this.buildInstance(shikiTheme)
      .then((md) => {
        this.instances.set(shikiTheme, md)
        this.building.delete(shikiTheme)
        return md
      })
      .catch((err) => {
        this.building.delete(shikiTheme)
        throw err
      })

    this.building.set(shikiTheme, promise)
    return promise
  }

  private async buildInstance(shikiTheme: string): Promise<MarkdownIt> {
    await this.highlighter.ensureTheme(shikiTheme)
    const hl = await this.highlighter.get()

    const md = new MarkdownIt({
      html: false,
      linkify: true,
      typographer: false,
      breaks: false,
      highlight: (code, rawLang) => {
        const requested = normalizeLang(rawLang || '')
        const loaded = hl.getLoadedLanguages()
        const lang = requested && loaded.includes(requested) ? requested : 'plaintext'
        const trimmed = code.endsWith('\n') ? code.slice(0, -1) : code
        return hl.codeToHtml(trimmed, {
          lang: lang as BundledLanguage,
          theme: shikiTheme,
          transformers: [
            {
              name: 'zfolio:code-lang-class',
              code(node) {
                this.addClassToHast(node, `language-${lang}`)
              },
            },
          ],
        })
      },
    })

    const shikiFence = md.renderer.rules.fence
    md.renderer.rules.fence = (tokens, idx, options, env, self) => {
      const token = tokens[idx]
      const lang = normalizeLang(token?.info ?? '')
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

      const rendered = shikiFence
        ? shikiFence.call(self, tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options)

      const label = lang && lang !== 'plaintext' && lang !== 'text' ? lang : ''
      const header = label
        ? `<div class="zf-codeblock-bar"><span class="zf-codeblock-lang">${escapeHtml(label)}</span></div>`
        : ''
      return `<div class="zf-codeblock">${header}${rendered}</div>\n`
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

    md.use(katex, { mhchem: true, mathFence: true })
    md.use(latexBracketMathPlugin)
    md.use(cjkStrongPlugin)
    md.use(inlineSvgPlugin)
    md.use(safeInlineHtmlPlugin)
    md.use(calloutPlugin)
    md.use(footnote as unknown as PluginSimple)
    md.use(taskLists, { enabled: false, label: false })
    md.use(sub)
    md.use(sup)
    md.use(mark)

    return md
  }
}
