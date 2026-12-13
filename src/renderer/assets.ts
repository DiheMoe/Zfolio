import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import type { FontRegistry } from './fonts.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const requireFromHere = createRequire(import.meta.url)

function loadBundledGzipScript(filename: string, pkgSpec: string): StaticAsset {
  const bundledGz = join(HERE, 'assets', `${filename}.gz`)
  if (existsSync(bundledGz)) {
    return {
      body: readFileSync(bundledGz),
      contentType: 'application/javascript; charset=utf-8',
      contentEncoding: 'gzip',
    }
  }
  const bundledPlain = join(HERE, 'assets', filename)
  const filePath = existsSync(bundledPlain) ? bundledPlain : requireFromHere.resolve(pkgSpec)
  return {
    body: gzipSync(readFileSync(filePath), { level: 6 }),
    contentType: 'application/javascript; charset=utf-8',
    contentEncoding: 'gzip',
  }
}

export interface StaticAsset {
  body: Buffer
  contentType: string
  contentEncoding?: 'gzip'
}

export class AssetStore {
  private readonly fonts?: FontRegistry
  private katexCss: StaticAsset | null = null
  private katexFontsDir: string | null = null
  private readonly katexFontCache = new Map<string, StaticAsset>()
  private mermaidJs: StaticAsset | null = null
  private echartsJs: StaticAsset | null = null

  constructor(fonts?: FontRegistry) {
    this.fonts = fonts
  }

  get customFontsCss(): string {
    return this.fonts?.css ?? ''
  }

  warmup(): void {
    this.getKatexCss()
    this.getMermaidJs()
    this.getEchartsJs()
  }

  resolve(pathname: string): StaticAsset | null {
    if (pathname.startsWith('/assets/fonts/') && this.fonts) {
      const file = decodeURIComponent(basename(pathname))
      return this.fonts.resolve(file)
    }
    if (pathname === '/assets/katex/katex.min.css') {
      return this.getKatexCss()
    }
    if (pathname.startsWith('/assets/katex/fonts/')) {
      const file = basename(pathname)
      if (!file.endsWith('.woff2')) return null
      return this.getKatexFont(file)
    }
    if (pathname === '/assets/mermaid/mermaid.min.js') {
      return this.getMermaidJs()
    }
    if (pathname === '/assets/echarts/echarts.min.js') {
      return this.getEchartsJs()
    }
    return null
  }

  private getKatexCss(): StaticAsset {
    if (this.katexCss) return this.katexCss
    const bundledCss = join(HERE, 'assets', 'katex', 'katex.min.css')
    if (existsSync(bundledCss)) {
      this.katexFontsDir = join(HERE, 'assets', 'katex', 'fonts')
      this.katexCss = {
        body: readFileSync(bundledCss),
        contentType: 'text/css; charset=utf-8',
      }
      return this.katexCss
    }
    const cssPath = requireFromHere.resolve('katex/dist/katex.min.css')
    this.katexFontsDir = join(dirname(cssPath), 'fonts')
    const raw = readFileSync(cssPath, 'utf8')
    // 仅保留 woff2 字体源，避免 Chromium 请求不存在的 ttf/woff 变体。
    const trimmed = raw.replace(/src:\s*([^;]+);/g, (full, srcs: string) => {
      const match = /url\(["']?([^)"'\s]+\.woff2)["']?\)/.exec(srcs)
      return match?.[1] ? `src: url("${match[1]}") format("woff2");` : full
    })
    this.katexCss = {
      body: Buffer.from(trimmed, 'utf8'),
      contentType: 'text/css; charset=utf-8',
    }
    return this.katexCss
  }

  private getKatexFont(filename: string): StaticAsset | null {
    const cached = this.katexFontCache.get(filename)
    if (cached) return cached

    if (!this.katexFontsDir) {
      this.getKatexCss()
    }
    if (!this.katexFontsDir) return null

    try {
      const body = readFileSync(join(this.katexFontsDir, filename))
      const asset: StaticAsset = { body, contentType: 'font/woff2' }
      this.katexFontCache.set(filename, asset)
      return asset
    } catch {
      return null
    }
  }

  private getMermaidJs(): StaticAsset {
    if (this.mermaidJs) return this.mermaidJs
    this.mermaidJs = loadBundledGzipScript('mermaid.min.js', 'mermaid/dist/mermaid.min.js')
    return this.mermaidJs
  }

  private getEchartsJs(): StaticAsset {
    if (this.echartsJs) return this.echartsJs
    this.echartsJs = loadBundledGzipScript('echarts.min.js', 'echarts/dist/echarts.min.js')
    return this.echartsJs
  }
}
