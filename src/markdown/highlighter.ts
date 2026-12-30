import {
  bundledLanguages,
  bundledThemes,
  createHighlighter,
  type BundledLanguage,
  type BundledTheme,
  type Highlighter,
  type ThemedToken,
} from 'shiki'
import { invalidRequest } from '../domain/errors.js'
import { listPalettes } from '../domain/palettes.js'

const PRELOADED_LANGS: readonly BundledLanguage[] = [
  'javascript',
  'typescript',
  'python',
  'bash',
  'json',
  'yaml',
  'html',
  'css',
  'go',
  'rust',
  'sql',
  'diff',
]

// 可在代码块内部再声明语言的写法：嵌套围栏、`lang="ts"`、AsciiDoc 的 [source,java]、LaTeX minted、HAML 过滤器。
const EMBEDDED_LANG_RE =
  /(?:^[ \t>*+\-\d.]*(?:`{3,}|~{3,})[ \t]*|\blang[ \t]*=[ \t]*["'{]?|\[source,[ \t]*|\\begin\{minted\}\{|^[ \t]*:)([a-z][\w+#-]*)/gim

function isBundledLang(name: string): name is BundledLanguage {
  return Object.hasOwn(bundledLanguages, name)
}

export interface TokenizedCode {
  bg: string
  fg: string
  lines: ThemedToken[][]
  resolvedLang: string
}

export class CodeHighlighter {
  private instance: Highlighter | null = null
  private pending: Promise<Highlighter> | null = null

  async get(): Promise<Highlighter> {
    if (this.instance) return this.instance
    if (this.pending) return this.pending

    const themes = [...new Set(listPalettes().map((p) => p.shikiTheme))] as BundledTheme[]

    this.pending = createHighlighter({
      themes,
      langs: [...PRELOADED_LANGS],
    })
      .then((hl) => {
        this.instance = hl
        this.pending = null
        return hl
      })
      .catch((err) => {
        this.pending = null
        throw err
      })

    return this.pending
  }

  async ensureTheme(theme: string): Promise<void> {
    const hl = await this.get()
    if (hl.getLoadedThemes().includes(theme)) return
    if (!Object.hasOwn(bundledThemes, theme)) {
      throw invalidRequest(`不支持的代码高亮主题：${theme}`)
    }
    await hl.loadTheme(theme as BundledTheme)
  }

  async ensureLang(lang: string): Promise<string> {
    const normalized = lang.trim().toLowerCase()
    if (!normalized || normalized === 'text' || normalized === 'plaintext' || normalized === 'txt') {
      return 'plaintext'
    }
    const hl = await this.get()
    if (hl.getLoadedLanguages().includes(normalized)) return normalized
    if (isBundledLang(normalized)) {
      await hl.loadLanguage(normalized)
      return normalized
    }
    return 'plaintext'
  }

  /**
   * 加载代码块语言，以及 markdown / vue 等语法按需内嵌的语言。
   * Shiki 不会自动加载后者，缺失时嵌套代码不着色，且结果会取决于之前的请求恰好加载过什么。
   */
  async ensureLangsForCode(lang: string, code: string): Promise<string> {
    const resolved = await this.ensureLang(lang)
    if (!isBundledLang(resolved)) return resolved
    const grammar = (await bundledLanguages[resolved]()).default.at(-1)
    if (!grammar?.embeddedLangsLazy?.length) return resolved

    const embedded = new Set<string>()
    for (const match of code.matchAll(EMBEDDED_LANG_RE)) {
      embedded.add(match[1]!.toLowerCase())
    }
    await Promise.all([...embedded].map((name) => this.ensureLang(name)))
    return resolved
  }

  async tokenize(code: string, lang: string, theme: string): Promise<TokenizedCode> {
    await this.ensureTheme(theme)
    const resolvedLang = await this.ensureLangsForCode(lang, code)
    const hl = await this.get()
    const result = hl.codeToTokens(code, {
      lang: resolvedLang as BundledLanguage,
      theme: theme as BundledTheme,
    })
    return {
      bg: result.bg ?? '#1e1e1e',
      fg: result.fg ?? '#d4d4d4',
      lines: result.tokens,
      resolvedLang,
    }
  }

  dispose(): void {
    this.instance?.dispose()
    this.instance = null
    this.pending = null
  }
}
