import { resolve } from 'node:path'
import type { Page } from 'playwright-core'
import sharp from 'sharp'
import type { BundledTheme } from 'shiki'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPalette, listPalettes } from '../src/domain/palettes.js'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { MarkdownPipeline } from '../src/markdown/parser.js'
import { AssetStore } from '../src/renderer/assets.js'
import {
  buildChartColors,
  buildMermaidTheme,
  contrastRatio,
  mixHex,
} from '../src/renderer/diagram-theme.js'
import { hydrateDiagrams } from '../src/renderer/diagrams.js'
import { BrowserPool } from '../src/renderer/pool.js'
import { composeHtmlDocument } from '../src/template/composer.js'
import { TemplateRegistry } from '../src/template/loader.js'
import { testPoolOptions } from './helpers/chromium.js'

const highlighter = new CodeHighlighter()
const markdown = new MarkdownPipeline(highlighter)
const templates = new TemplateRegistry(resolve(process.cwd(), 'templates'))
const pool = new BrowserPool(testPoolOptions(), new AssetStore())

beforeAll(() => pool.warmup())
afterAll(async () => {
  await pool.shutdown()
  highlighter.dispose()
})

async function withPage<T>(
  source: string,
  templateName: string,
  inspect: (page: Page) => Promise<T>,
  style: { accent?: string; fontFamily?: string } = {},
): Promise<T> {
  const template = templates.get(templateName)
  const palette = getPalette(template.manifest.defaultPalette)
  const parsed = await markdown.render(source, palette.shikiTheme, {})
  const html = composeHtmlDocument({
    template,
    palette,
    bodyHtml: parsed.html,
    meta: { title: '标题' },
    style,
    features: parsed.features,
    includePageSlot: false,
    locale: 'zh-CN',
  })
  return pool.run({ width: 780, scale: 1, inlineAssets: {} }, async (page) => {
    await page.setContent(html, { waitUntil: 'load' })
    await hydrateDiagrams(page, parsed.features, palette, style.accent ?? palette.tokens.accent)
    return inspect(page)
  })
}

const FLOW = '```mermaid\nflowchart LR\n  A[客户端] -- 是 --> B[返回 429]\n```'
const chart = (option: object) => `\`\`\`echarts\n${JSON.stringify(option)}\n\`\`\``
const BAR = {
  title: { text: '请求量' },
  xAxis: { type: 'category', data: ['7月', '8月'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [12, 15] }],
}

describe('palette readability', () => {
  for (const palette of listPalettes()) {
    it(`keeps diagram text readable in ${palette.name}`, () => {
      const accent = palette.tokens.accent
      const theme = buildMermaidTheme({
        palette,
        accent,
        chartColors: palette.chartColors ?? buildChartColors(accent),
        fontFamily: 'sans-serif',
      }) as Record<string, string>
      const pairs = [
        ['primaryTextColor', 'primaryColor'],
        ['noteTextColor', 'noteBkgColor'],
        ['actorTextColor', 'actorBkg'],
        ['taskTextColor', 'taskBkgColor'],
        ['fg', 'edgeLabelBackground'],
        ...Array.from({ length: 6 }, (_, i) => ['pieSectionTextColor', `pie${i + 1}`]),
        ...Array.from({ length: 6 }, (_, i) => [`cScaleLabel${i}`, `cScale${i}`]),
      ]
      for (const [text, background] of pairs) {
        const color = text === 'fg' ? palette.tokens.fg : theme[text!]!
        expect(contrastRatio(color, theme[background!]!), `${text} on ${background}`).toBeGreaterThan(4.4)
      }
      for (let i = 0; i < 6; i++) {
        expect(
          contrastRatio(theme[`gitBranchLabel${i}`]!, theme[`git${i}`]!),
          `git label ${i}`,
        ).toBeGreaterThan(3)
      }
    })

    it(`keeps code comments readable in ${palette.name}`, async () => {
      const { html } = await markdown.render('```ts\n// 注释\n```', palette.shikiTheme as BundledTheme, {})
      const color = /style="color:(#[0-9a-f]{6})[^"]*">\/\/ 注释/i.exec(html)?.[1]
      expect(color).toBeDefined()
      expect(contrastRatio(color!, palette.tokens.preBg)).toBeGreaterThan(4.4)
    })
  }

  it('leads chart colours with the accent and defers lookalikes', () => {
    expect(buildChartColors('#38bdf8').slice(0, 2)).toEqual(['#38bdf8', '#10b981'])
    expect(buildChartColors('#9f3a2b').slice(0, 2)).toEqual(['#9f3a2b', '#0ea5e9'])
    expect(new Set(buildChartColors('#38bdf8')).size).toBe(6)
  })
})

describe('diagram rendering', () => {
  it('uses the page font and palette for Mermaid', async () => {
    const result = await withPage(FLOW, 'brief', (page) =>
      page.evaluate(() => {
        const svg = document.querySelector('.zf-mermaid-rendered svg')!
        return {
          font: getComputedStyle(svg.querySelector('.nodeLabel, .node text')!).fontFamily,
          fill: getComputedStyle(svg.querySelector('.node rect')!).fill,
          labelOpacity: getComputedStyle(svg.querySelector('.edgeLabel rect')!).opacity,
        }
      }),
    )
    const { accent, surface } = getPalette('light').tokens
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(mixHex(accent, surface, 0.1).slice(i, i + 2), 16))
    expect(result.font).toContain('Inter')
    expect(result.fill).toBe(`rgb(${r}, ${g}, ${b})`)
    expect(result.labelOpacity).toBe('1')
  })

  it('accepts any CSS colour as accent and custom fonts, ignoring invalid colours', async () => {
    const fillOf = (accent: string) =>
      withPage(
        FLOW,
        'brief',
        (page) =>
          page.evaluate(() => {
            const svg = document.querySelector('.zf-mermaid-rendered svg')!
            return [
              getComputedStyle(svg.querySelector('.node rect')!).fill,
              getComputedStyle(svg.querySelector('.nodeLabel, .node text')!).fontFamily,
            ]
          }),
        { accent, fontFamily: '"Noto Serif CJK SC", serif' },
      )
    const [named, hex, invalid] = await Promise.all([
      fillOf('rebeccapurple'),
      fillOf('#663399'),
      fillOf('not-a-colour'),
    ])
    expect(named).toEqual(hex)
    expect(named[1]).toContain('Noto Serif CJK SC')
    expect(invalid[0]).not.toBe(named[0])
    expect(invalid[0]).toMatch(/^rgb/)
  })

  it('respects a theme chosen inside the diagram without leaking it to the others', async () => {
    const directive = '```mermaid\n%%{init: {"theme": "forest"}}%%\nflowchart LR\n  A --> B\n```'
    const frontMatter = '```mermaid\n---\nconfig:\n  theme: forest\n---\nflowchart LR\n  A --> B\n```'
    const mention = '```mermaid\nflowchart LR\n  A["theme: forest"] --> B\n```'
    const fills = await withPage([FLOW, directive, frontMatter, mention].join('\n\n'), 'brief', (page) =>
      page.evaluate(() =>
        [...document.querySelectorAll('.zf-mermaid-rendered svg')].map(
          (svg) => getComputedStyle(svg.querySelector('.node rect')!).fill,
        ),
      ),
    )
    const forest = 'rgb(205, 228, 152)'
    expect(fills).toEqual([fills[0], forest, forest, fills[0]])
    expect(fills[0]).not.toBe(forest)
  })

  /** 图表内容（文字与图形）到画布四边的留白。 */
  const chartMargins = (page: Page) =>
    page.evaluate(() => {
      const svg = document.querySelector('.zf-echarts-rendered svg')!
      const frame = svg.getBoundingClientRect()
      const boxes = [...svg.querySelectorAll('text')].map((el) => el.getBoundingClientRect())
      return {
        left: Math.min(...boxes.map((box) => box.left)) - frame.left,
        right: frame.right - Math.max(...boxes.map((box) => box.right)),
        top: Math.min(...boxes.map((box) => box.top)) - frame.top,
        bottom: frame.bottom - Math.max(...boxes.map((box) => box.bottom)),
        font: getComputedStyle(svg.querySelector('text')!).fontFamily,
      }
    })

  it('leaves no large gap below axis charts and uses the page font', async () => {
    const margins = await withPage(chart(BAR), 'brief', chartMargins)
    expect(margins.bottom).toBeLessThan(20)
    expect(margins.font).toContain('Inter')
  })

  it('never clips axis labels', async () => {
    const cases = [
      {
        legend: { bottom: 0 },
        xAxis: { type: 'value' },
        yAxis: { type: 'category', data: ['payment-callback-service', 'gateway'] },
        series: [{ name: '错误数', type: 'bar', data: [120, 1_200_000] }],
      },
      {
        xAxis: { type: 'category', boundaryGap: false, data: ['2026-01-01', '2026-01-02', '2026-01-03'] },
        yAxis: { type: 'value', name: '毫秒' },
        series: [{ type: 'line', data: [1, 2, 3] }],
      },
      {
        xAxis: { type: 'category', name: '月份', data: ['1月', '2月'] },
        yAxis: { type: 'value', name: '请求量（万次）', nameLocation: 'middle', nameGap: 40 },
        series: [{ type: 'line', data: [10_000, 20_000] }],
      },
      {
        title: { text: '延迟' },
        xAxis: {
          type: 'category',
          boundaryGap: false,
          data: ['2026-01-01 12:00:00', '2026-01-02 12:00:00', '2026-01-03 12:00:00'],
        },
        yAxis: { type: 'value' },
        series: [{ type: 'line', data: [1, 2, 3] }],
      },
      {
        xAxis: { type: 'category', name: '统计月份（自然月）', data: ['1月', '2月'] },
        yAxis: { type: 'value', name: '平均每日请求量（万次）' },
        series: [{ type: 'line', data: [1, 2] }],
      },
    ]
    for (const option of cases) {
      const margins = await withPage(chart(option), 'brief', chartMargins)
      for (const side of ['left', 'right', 'top', 'bottom'] as const) {
        expect(margins[side], `${side} of ${JSON.stringify(option.xAxis)}`).toBeGreaterThanOrEqual(-0.5)
      }
    }
  })

  it('leaves an explicit grid untouched', async () => {
    const margins = await withPage(chart({ ...BAR, grid: { bottom: 120 } }), 'brief', chartMargins)
    expect(margins.bottom).toBeGreaterThan(90)
  })
})

describe('radar charts', () => {
  const radar = {
    indicator: ['性能', '安全', '成本', '稳定', '扩展'].map((name) => ({ name, max: 100 })),
  }
  const series = [{ type: 'radar', data: [{ name: 'A', value: [95, 72, 53, 88, 90] }] }]
  const textBoxes = (option: object) =>
    withPage(chart(option), 'brief', (page) =>
      page.evaluate(() => {
        const svg = document.querySelector('.zf-echarts-rendered svg')!
        const { top, bottom } = svg.getBoundingClientRect()
        return Object.fromEntries(
          [...svg.querySelectorAll('text')].map((el) => {
            const box = el.getBoundingClientRect()
            return [el.textContent, { top: box.top - top, bottom: box.bottom - top, height: bottom - top }]
          }),
        )
      }),
    )

  it('keeps the top indicator clear of the title and legend', async () => {
    const legendOnly = await textBoxes({ legend: { data: ['A'] }, radar, series })
    expect(legendOnly['性能']!.top).toBeGreaterThan(legendOnly['A']!.bottom)
    expect(legendOnly['成本']!.bottom).toBeLessThanOrEqual(legendOnly['成本']!.height)

    const both = await textBoxes({
      title: { text: '标题', subtext: '副标题', left: 'center' },
      legend: { bottom: 0 },
      radar,
      series,
    })
    expect(both['性能']!.top).toBeGreaterThan(both['副标题']!.bottom)
    expect(both['成本']!.bottom).toBeLessThan(both['A']!.top)
  })

  it('respects an explicit position and leaves charts without a top row alone', async () => {
    const plain = await textBoxes({ radar, series })
    const bottomLegend = await textBoxes({ legend: { bottom: 0 }, radar, series })
    expect(bottomLegend['性能']).toEqual(plain['性能'])
    for (const position of [{ center: ['50%', '50%'] }, { radius: '75%' }]) {
      const fixed = await textBoxes({ legend: {}, radar: { ...radar, ...position }, series })
      expect(fixed['性能'], JSON.stringify(position)).toEqual(plain['性能'])
    }
  })
})

describe('progress and meter bars', () => {
  for (const palette of listPalettes()) {
    it(`keeps the fill distinct from the track in ${palette.name}`, () => {
      const { fg, surface, accent } = palette.tokens
      const track = mixHex(fg, surface, 0.12)
      const fills = [palette.chartColors?.[0] ?? accent, ...['#16a34a', '#d97706', '#ef4444'].map((c) => mixHex(c, fg, 0.78))]
      for (const fill of fills) expect(contrastRatio(fill, track), fill).toBeGreaterThan(3)
    })
  }

  it('fills the whole height of the bar up to its value', async () => {
    const source =
      '<progress value="50" max="100"></progress>\n\n<meter value="0.5">50%</meter>\n\n<progress></progress>'
    for (const template of ['brief', 'terminal']) {
      const samples = await withPage(source, template, async (page) => {
        const out: string[][] = []
        for (const bar of await page.locator('progress, meter').all()) {
          const { data, info } = await sharp(await bar.screenshot())
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
          out.push(
            [
              [0.3, 0.3],
              [0.3, 0.7],
              [0.7, 0.3],
              [0.7, 0.7],
            ].map(([x, y]) => {
              const at = (Math.floor(info.height * y!) * info.width + Math.floor(info.width * x!)) * 3
              return [...data.subarray(at, at + 3)].join(',')
            }),
          )
        }
        return out
      })
      for (const [topLeft, bottomLeft, topRight, bottomRight] of samples.slice(0, 2)) {
        expect(topLeft).toBe(bottomLeft)
        expect(topRight).toBe(bottomRight)
        expect(topLeft).not.toBe(topRight)
      }
      expect(new Set(samples[2]).size).toBe(1)
    }
  })
})

describe('container edge spacing', () => {
  const source = '# 标题\n\n> [!TIP]\n> 提示\n\n> 引用\n\n正文 `code`\n\n末段'

  for (const template of templates.list()) {
    const { name } = template.manifest
    it(`has no stray margins at container edges in ${name}`, async () => {
      const result = await withPage(source, name, (page) =>
        page.evaluate(() => {
          const prose = document.querySelector('.zf-prose')!
          return {
            first: getComputedStyle(prose.firstElementChild!).marginTop,
            last: getComputedStyle(prose.lastElementChild!).marginBottom,
            callout: getComputedStyle(document.querySelector('.zf-callout-body')!.lastElementChild!).marginBottom,
            quote: getComputedStyle(document.querySelector('.zf-prose blockquote')!.lastElementChild!).marginBottom,
            codeBreak: getComputedStyle(document.querySelector('.zf-prose p code')!).getPropertyValue(
              'box-decoration-break',
            ),
          }
        }),
      )
      expect(result).toEqual({ first: '0px', last: '0px', callout: '0px', quote: '0px', codeBreak: 'clone' })
    })
  }
})
