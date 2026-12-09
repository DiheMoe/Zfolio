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
  'tsx',
  'jsx',
  'python',
  'go',
  'rust',
  'c',
  'cpp',
  'java',
  'kotlin',
  'swift',
  'shell',
  'bash',
  'sql',
  'html',
  'css',
  'scss',
  'json',
  'yaml',
  'toml',
  'xml',
  'markdown',
  'dockerfile',
  'makefile',
  'diff',
  'nginx',
  'ini',
  'graphql',
  'vue',
]

const EXTRA_PRELOADED_THEMES: readonly BundledTheme[] = [
  'one-dark-pro',
  'tokyo-night',
  'dracula',
  'vitesse-dark',
  'vitesse-light',
]

export interface TokenizedCode {
  bg: string
  fg: string
  lines: ThemedToken[][]
  resolvedLang: string
}

export class CodeHighlighter {
  private instance: Highlighter | null = null
  private pending: Promise<Highlighter> | null = null
  private loadedThemes = new Set<string>()
  private loadedLangs = new Set<string>()

  async get(): Promise<Highlighter> {
    if (this.instance) return this.instance
    if (this.pending) return this.pending

    const themes = [
      ...new Set([
        ...listPalettes().map((p) => p.shikiTheme),
        ...EXTRA_PRELOADED_THEMES,
      ]),
    ] as BundledTheme[]

    this.pending = createHighlighter({
      themes,
      langs: [...PRELOADED_LANGS],
    })
      .then((hl) => {
        for (const t of themes) this.loadedThemes.add(t)
        for (const l of PRELOADED_LANGS) this.loadedLangs.add(l)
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
    if (this.loadedThemes.has(theme)) return
    if (!(theme in bundledThemes)) {
      throw invalidRequest(`不支持的代码高亮主题：${theme}`)
    }
    await hl.loadTheme(theme as BundledTheme)
    this.loadedThemes.add(theme)
  }

  async ensureLang(lang: string): Promise<string> {
    const normalized = lang.trim().toLowerCase()
    if (!normalized || normalized === 'text' || normalized === 'plaintext' || normalized === 'txt') {
      return 'plaintext'
    }
    const hl = await this.get()
    if (this.loadedLangs.has(normalized)) return normalized
    if (normalized in bundledLanguages) {
      await hl.loadLanguage(normalized as BundledLanguage)
      this.loadedLangs.add(normalized)
      return normalized
    }
    const loaded = hl.getLoadedLanguages()
    if (loaded.includes(normalized)) return normalized
    return 'plaintext'
  }

  async tokenize(code: string, lang: string, theme: string): Promise<TokenizedCode> {
    await this.ensureTheme(theme)
    const resolvedLang = await this.ensureLang(lang)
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
    this.loadedThemes.clear()
    this.loadedLangs.clear()
  }
}
