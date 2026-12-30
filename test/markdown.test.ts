import { afterAll, describe, expect, it } from 'vitest'
import { extractFrontmatter } from '../src/markdown/frontmatter.js'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { INLINE_ASSET_ORIGIN, MarkdownPipeline } from '../src/markdown/parser.js'
import { AssetStore } from '../src/renderer/assets.js'

describe('frontmatter extraction', () => {
  it('extracts template, palette, and meta fields while stripping frontmatter', () => {
    const input = [
      '---',
      'template: editorial',
      'palette: warm-paper',
      'title: 架构复盘',
      'badge: 研报',
      'tags:',
      '  - Zefiro',
      '  - 性能',
      '---',
      '# 正文',
    ].join('\n')

    const result = extractFrontmatter(input)
    expect(result.template).toBe('editorial')
    expect(result.palette).toBe('warm-paper')
    expect(result.meta.title).toBe('架构复盘')
    expect(result.meta.badge).toBe('研报')
    expect(result.meta.tags).toEqual(['Zefiro', '性能'])
    expect(result.body.trim()).toBe('# 正文')
  })

  it('falls back to original markdown when frontmatter YAML is malformed', () => {
    const broken = '---\ntitle: [unclosed\n---\nhello'
    const result = extractFrontmatter(broken)
    expect(result.body).toBe(broken)
    expect(result.meta).toEqual({})
  })
})

describe('markdown pipeline', () => {
  const highlighter = new CodeHighlighter()
  const pipeline = new MarkdownPipeline(highlighter)

  afterAll(() => {
    highlighter.dispose()
  })

  it('detects math, mermaid, echarts, renders callouts, rewrites inline assets, and escapes raw HTML', async () => {
    const md = [
      '<script>alert(1)</script>',
      '',
      '> [!WARNING] 内存警告',
      '> 测试机只有 1 GB 内存。',
      '',
      '行内公式 $E = mc^2$',
      '',
      '![图表](asset://chart.png)',
      '',
      '```mermaid',
      'graph LR; A-->B;',
      '```',
      '',
      '```echarts',
      '{"xAxis":{"type":"category","data":["A"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[10]}]}',
      '```',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {
      'chart.png': 'data:image/png;base64,AAAA',
    })

    expect(parsed.html).not.toContain('<script>')
    expect(parsed.html).toContain('&lt;script&gt;')
    expect(parsed.html).toContain('zf-callout--warning')
    expect(parsed.html).toContain('内存警告')
    expect(parsed.html).toContain(`${INLINE_ASSET_ORIGIN}chart.png`)
    expect(parsed.features).toEqual({ math: true, mermaid: true, echarts: true })
  })

  it('parses CJK strong, em, strikethrough, and mark delimiters adjacent to Chinese punctuation and inside links', async () => {
    const md = [
      '需要区分**「份额占比下降」**与*「斜体强调」*与~~「旧方案」~~与==「核心结论」==，代码 `**「保留原样」**` 不受影响。',
      '链接内：[**「报告」**](https://example.com) / [*「斜体」*](https://example.com) / [~~「旧」~~](https://example.com) / [==「重」==](https://example.com)',
    ].join('\n\n')
    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.html).toContain('<strong>「份额占比下降」</strong>')
    expect(parsed.html).toContain('<em>「斜体强调」</em>')
    expect(parsed.html).toContain('<s>「旧方案」</s>')
    expect(parsed.html).toContain('<mark>「核心结论」</mark>')
    expect(parsed.html).toContain('<code>**「保留原样」**</code>')
    expect(parsed.html).toContain('<a href="https://example.com"><strong>「报告」</strong></a>')
    expect(parsed.html).toContain('<a href="https://example.com"><em>「斜体」</em></a>')
    expect(parsed.html).toContain('<a href="https://example.com"><s>「旧」</s></a>')
    expect(parsed.html).toContain('<a href="https://example.com"><mark>「重」</mark></a>')
  })

  it('renders block and inline SVG with isolated IDs/styles while keeping code spans escaped', async () => {
    const md = [
      '状态：<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#22c55e"/></svg> 运行正常，代码 `<svg><rect/></svg>` 保留原样。',
      '',
      '<svg viewBox="0 0 400 120">',
      '  <defs>',
      '    <linearGradient id="grad" x1="0" y1="0" x2="1" y2="0">',
      '      <stop offset="0%" stop-color="#2563eb"/>',
      '      <stop offset="100%" stop-color="#0ea5e9"/>',
      '    </linearGradient>',
      '  </defs>',
      '',
      '  <style>#card { fill: url(#grad); }</style>',
      '  <rect id="card" width="400" height="120" rx="12"/>',
      '  <image href="asset://logo.png" x="10" y="10" width="24" height="24"/>',
      '</svg>',
      '',
      '<svg viewBox="0 0 100 40"><defs><linearGradient id="grad"><stop offset="0%"/></linearGradient></defs><rect width="100" height="40" fill="url(#grad)"/></svg>',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {
      'logo.png': 'data:image/png;base64,AAAA',
    })

    expect(parsed.html).toContain('<span class="zf-svg-inline"><svg')
    expect(parsed.html).toContain('<code>&lt;svg&gt;&lt;rect/&gt;&lt;/svg&gt;</code>')
    expect(parsed.html).toContain('<figure class="zf-svg"><svg')
    expect(parsed.html).toContain('id="zf-svg-1-grad"')
    expect(parsed.html).toContain('id="zf-svg-2-grad"')
    expect(parsed.html).toContain('@scope (.zf-svg-1-scope)')
    expect(parsed.html).toContain('#zf-svg-1-card { fill: url(#zf-svg-1-grad); }')
    expect(parsed.html).toContain(`${INLINE_ASSET_ORIGIN}logo.png`)
  })

  it('renders fenced svg blocks, strips scripts/handlers, isolates IDs, and handles XML preambles', async () => {
    const md = [
      '```svg',
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
      '<!-- generated by model -->',
      '<svg viewBox="0 0 200 100" onload="alert(1)">',
      '  <defs><linearGradient id="cat"><stop offset="0%" stop-color="#f59e0b"/></linearGradient></defs>',
      '  <script>alert(1)</script>',
      '  <rect width="200" height="100" fill="url(#cat)" onclick="evil()"/>',
      '</svg>',
      '```',
      '',
      '```svg',
      '<svg viewBox="0 0 120 60">',
      '  <defs><linearGradient id="cat"><stop offset="0%" stop-color="#38bdf8"/></linearGradient></defs>',
      '  <circle cx="60" cy="30" r="20" fill="url(#cat)"/>',
      '</svg>',
      '```',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.html).not.toContain('zf-codeblock')
    expect(parsed.html).not.toContain('<script')
    expect(parsed.html).not.toContain('onload')
    expect(parsed.html).not.toContain('onclick')
    expect(parsed.html).toContain('<figure class="zf-svg"><svg')
    expect(parsed.html).toContain('id="zf-svg-0-cat"')
    expect(parsed.html).toContain('fill="url(#zf-svg-0-cat)"')
    expect(parsed.html).toContain('id="zf-svg-1-cat"')
    expect(parsed.html).toContain('fill="url(#zf-svg-1-cat)"')
  })

  it('falls back to code block for broken or trailing-content svg fences and preserves non-SVG xml/html fences', async () => {
    const md = [
      '```svg',
      '<svg viewBox="0 0 100 100"><rect width="50"</svg>',
      '```',
      '',
      '```svg',
      '<svg viewBox="0 0 100 100"><rect width="50" height="50"/></svg>',
      '<div>extra trailing content</div>',
      '```',
      '',
      '```xml',
      '<?xml version="1.0"?>',
      '<svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="20" fill="#10b981"/></svg>',
      '```',
      '',
      '```html',
      '<svg viewBox="0 0 60 60"><rect width="60" height="60" fill="#6366f1"/></svg>',
      '```',
      '',
      '```xml',
      '<config><item name="demo"/></config>',
      '```',
      '',
      '```html',
      '<div class="card">hello</div>',
      '```',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {})
    const figureMatches = parsed.html.match(/<figure class="zf-svg">/g) ?? []
    expect(figureMatches).toHaveLength(2)

    const codeblockMatches = parsed.html.match(/<div class="zf-codeblock">/g) ?? []
    expect(codeblockMatches).toHaveLength(4)
    expect(parsed.html).toContain('<span class="zf-codeblock-lang">svg</span>')
    expect(parsed.html).toContain('<span class="zf-codeblock-lang">xml</span>')
    expect(parsed.html).toContain('<span class="zf-codeblock-lang">html</span>')
  })

  it('allows attribute-free safe inline HTML formatting tags while escaping unsafe tags and attributes', async () => {
    const md = [
      '<kbd>Ctrl</kbd>+<kbd>C</kbd>、x<sup>2</sup>、H<sub>2</sub>O、第一行<br/>第二行、<u>下划线</u>、<mark>高亮</mark>',
      '代码 `<kbd>Ctrl</kbd>`、恶意 <kbd onclick="alert(1)">X</kbd>、<img src=x onerror=alert(1)>',
    ].join('\n\n')

    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.html).toContain('<kbd>Ctrl</kbd>+<kbd>C</kbd>')
    expect(parsed.html).toContain('x<sup>2</sup>')
    expect(parsed.html).toContain('H<sub>2</sub>O')
    expect(parsed.html).toContain('第一行<br>第二行')
    expect(parsed.html).toContain('<u>下划线</u>')
    expect(parsed.html).toContain('<mark>高亮</mark>')
    expect(parsed.html).toContain('<code>&lt;kbd&gt;Ctrl&lt;/kbd&gt;</code>')
    expect(parsed.html).toContain('&lt;kbd onclick=&quot;alert(1)&quot;&gt;')
    expect(parsed.html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('preserves all KaTeX @font-face declarations and base .katex rule when trimming CSS', () => {
    const store = new AssetStore()
    const css = store.resolve('/assets/katex/katex.min.css')?.body.toString('utf8') ?? ''
    const fontFaces = css.match(/@font-face/g) ?? []
    expect(fontFaces).toHaveLength(20)
    expect(css).toContain('.katex{font:')
    expect(css).not.toContain('.ttf')
    expect(css).not.toContain('.woff)')
  })

  it('supports LaTeX bracket math delimiters, math fences, details blocks, callout aliases, and on-demand Shiki languages', async () => {
    const md = [
      '行内公式 \\(a^2 + b^2 = c^2\\) 与代码 `\\[keep\\]`。',
      '',
      '\\[',
      '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
      '\\]',
      '',
      '```math',
      'E = mc^2',
      '```',
      '',
      '> [!INFO]',
      '> Obsidian 风格信息块。',
      '',
      '> [!DANGER] 高危操作',
      '> 删除前请先备份。',
      '',
      '<details>',
      '<summary>展开 **详细说明**</summary>',
      '',
      '- 第一项',
      '- 第二项',
      '</details>',
      '',
      '```lua',
      'local function greet(name)',
      '  return "hi " .. name',
      'end',
      '```',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.features.math).toBe(true)
    expect(parsed.html).toContain('class="katex-display"')
    expect(parsed.html).toContain('<code>\\[keep\\]</code>')
    expect(parsed.html).toContain('zf-callout--note')
    expect(parsed.html).toContain('<span>信息</span>')
    expect(parsed.html).toContain('zf-callout--caution')
    expect(parsed.html).toContain('<span>高危操作</span>')
    expect(parsed.html).toContain('<details open class="zf-details">')
    expect(parsed.html).toContain('<summary class="zf-details-summary">展开 <strong>详细说明</strong></summary>')
    expect(parsed.html).toContain('<li>第一项</li>')
    expect(parsed.html).toContain('<span class="zf-codeblock-lang">lua</span>')
    expect(parsed.html).toContain('color:#')
  })

  it('highlights dynamically loaded Shiki languages even after pipeline warmup', async () => {
    await pipeline.warmup(['github-light'])
    for (const [lang, snippet] of [
      ['zig', 'const std = @import("std");\npub fn main() void {}'],
      ['haskell', 'main :: IO ()\nmain = putStrLn "hi"'],
      ['julia', 'function add(a, b)\n  return a + b\nend'],
    ] as const) {
      const parsed = await pipeline.render(`\`\`\`${lang}\n${snippet}\n\`\`\``, 'github-light', {})
      expect(parsed.html, `expected ${lang} to be syntax-highlighted`).toContain('style="color:')
      expect(parsed.html).toContain(`language-${lang}`)
    }
  })

  it('parses large multi-line inline SVG in linear time', async () => {
    const rects = Array.from(
      { length: 1500 },
      (_, i) => `  <rect x="${i % 50}" y="${Math.floor(i / 50)}" width="1" height="1"/>`,
    )
    const md = ['<svg viewBox="0 0 100 100">', ...rects, '</svg>'].join('\n')
    const started = performance.now()
    const parsed = await pipeline.render(md, 'github-light', {})
    const elapsedMs = performance.now() - started

    expect(parsed.html).toContain('<figure class="zf-svg"><svg')
    expect(elapsedMs).toBeLessThan(300)
  })

  it('highlights dynamically loaded Shiki languages inside blockquotes and lists on first render', async () => {
    const isolatedHl = new CodeHighlighter()
    const isolatedPipeline = new MarkdownPipeline(isolatedHl)
    try {
      await isolatedPipeline.warmup(['github-light'])
      const md = [
        '> ```nim',
        '> proc greet(name: string): string =',
        '>   result = "hi " & name',
        '> ```',
        '',
        '- 列表中的代码：',
        '',
        '  ```elixir',
        '  defmodule Demo do',
        '    def run(x), do: x + 1',
        '  end',
        '  ```',
      ].join('\n')

      const parsed = await isolatedPipeline.render(md, 'github-light', {})
      expect(parsed.html).toContain('language-nim')
      expect(parsed.html).toContain('language-elixir')
      expect(parsed.html).toContain('style="color:')
    } finally {
      isolatedHl.dispose()
    }
  })

  it('resolves Chinese inline asset keys and scopes URLs per render', async () => {
    const md = [
      '![中文插图](asset://中文图.png)',
      '',
      '<svg viewBox="0 0 40 40"><image href="asset://中文图.png" width="40" height="40"/></svg>',
    ].join('\n')

    const parsed = await pipeline.render(
      md,
      'github-light',
      { '中文图.png': 'data:image/png;base64,AA==' },
      'scope-123',
    )
    const expectedUrl = 'https://zfolio.local/inline/scope-123/%E4%B8%AD%E6%96%87%E5%9B%BE.png'
    expect(parsed.html).toContain(`src="${expectedUrl}"`)
    expect(parsed.html).toContain(`href="${expectedUrl}"`)
  })

  it('supports ++underline++, safe HTML/CSS styling, single-line details, admonitions, deflists, and codeblock annotations', async () => {
    const md = [
      '这是 ++下划线++、++「中文下划线」++ 与 [++链接下划线++](https://example.com)，而 **无空格中文夹 C++**：使用C++和G++编译器不应误伤。',
      '',
      '<span style="color:#e74c3c; font-size:18px; background:url(http://evil.test/x.png); position:fixed">彩色大号文字</span>',
      '',
      '<div style="display:flex; gap:12px; background: linear-gradient(135deg, #667eea, #764ba2); padding: 12px; border-radius: 8px">',
      '安全容器内的 **加粗文本**。',
      '</div>',
      '',
      '<details><summary>单行折叠</summary>这里是单行隐藏内容</details>',
      '',
      '::: tip 自定义提示',
      '支持 VuePress / VitePress 风格容器。',
      ':::',
      '',
      '::: details 容器折叠',
      '折叠正文内容。',
      ':::',
      '',
      'Zfolio',
      ': 面向 IM 机器人的 Markdown 转图片渲染服务。',
      ': 支持公式、图表与安全 HTML。',
      '',
      '```ts {2} showLineNumbers=10 title="demo.ts"',
      'const a = 1',
      'const b = 2',
      'const old = 3 // [!code --]',
      'const next = 4 // [!code ++]',
      '```',
      '',
      '```diff',
      '- const legacy = true',
      '+ const modern = true',
      '```',
    ].join('\n')

    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.html).toContain('<ins>下划线</ins>')
    expect(parsed.html).toContain('<ins>「中文下划线」</ins>')
    expect(parsed.html).toContain('<a href="https://example.com"><ins>链接下划线</ins></a>')
    expect(parsed.html).toContain('<strong>无空格中文夹 C++</strong>：使用C++和G++编译器不应误伤')

    expect(parsed.html).toContain('<span style="color: #e74c3c; font-size: 18px">彩色大号文字</span>')
    expect(parsed.html).not.toContain('evil.test')
    expect(parsed.html).not.toContain('position:')
    expect(parsed.html).toContain('linear-gradient(135deg, #667eea, #764ba2)')
    expect(parsed.html).toContain('<strong>加粗文本</strong>')

    expect(parsed.html).toContain('<summary class="zf-details-summary">单行折叠</summary>')
    expect(parsed.html).toContain('这里是单行隐藏内容')
    expect(parsed.html).toContain('zf-callout--tip')
    expect(parsed.html).toContain('<span>自定义提示</span>')
    expect(parsed.html).toContain('<summary class="zf-details-summary">容器折叠</summary>')

    expect(parsed.html).toContain('<dl>')
    expect(parsed.html).toContain('<dt>Zfolio</dt>')
    expect(parsed.html).toContain('<dd>面向 IM 机器人的 Markdown 转图片渲染服务。</dd>')

    expect(parsed.html).toContain('zf-codeblock--numbered')
    expect(parsed.html).toContain('<span class="zf-codeblock-title">demo.ts</span>')
    expect(parsed.html).toContain('data-line="10"')
    expect(parsed.html).toContain('zf-line-highlight')
    expect(parsed.html).toContain('zf-line-del')
    expect(parsed.html).toContain('zf-line-add')
    expect(parsed.html).not.toContain('[!code ++]')
    expect(parsed.html).not.toContain('[!code --]')
  })
})
