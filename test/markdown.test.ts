import { afterAll, describe, expect, it } from 'vitest'
import { extractFrontmatter } from '../src/markdown/frontmatter.js'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { INLINE_ASSET_ORIGIN, MarkdownPipeline } from '../src/markdown/parser.js'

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

  it('parses CJK strong delimiters adjacent to Chinese punctuation without affecting inline code', async () => {
    const md = '需要区分**「份额占比下降」**与**「业务衰退」**，代码 `**「保留原样」**` 不受影响。'
    const parsed = await pipeline.render(md, 'github-light', {})
    expect(parsed.html).toContain('<strong>「份额占比下降」</strong>与<strong>「业务衰退」</strong>')
    expect(parsed.html).toContain('<code>**「保留原样」**</code>')
  })
})
