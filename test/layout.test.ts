import { resolve } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPalette } from '../src/domain/palettes.js'
import type { SplitMode } from '../src/domain/types.js'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { MarkdownPipeline } from '../src/markdown/parser.js'
import { AssetStore } from '../src/renderer/assets.js'
import { computePageSlices, showPageSlice } from '../src/renderer/pagination.js'
import { BrowserPool } from '../src/renderer/pool.js'
import { fitOverflowingTables } from '../src/renderer/tables.js'
import { composeHtmlDocument } from '../src/template/composer.js'
import { TemplateRegistry } from '../src/template/loader.js'
import { testPoolOptions } from './helpers/chromium.js'

const PAGE_HEIGHT = 900

describe('rendered layout', () => {
  const templates = new TemplateRegistry(resolve(process.cwd(), 'templates'))
  const highlighter = new CodeHighlighter()
  const markdown = new MarkdownPipeline(highlighter)
  const pool = new BrowserPool(testPoolOptions(), new AssetStore())

  async function withPage<T>(md: string, task: (page: Page) => Promise<T>): Promise<T> {
    const parsed = await markdown.render(md, 'github-light', {})
    const html = composeHtmlDocument({
      template: templates.get('plain'),
      palette: getPalette(templates.get('plain').manifest.defaultPalette),
      bodyHtml: parsed.html,
      meta: {},
      style: { width: 700 },
      features: parsed.features,
      includePageSlot: true,
      locale: 'zh-CN',
    })
    return pool.run({ width: 700, scale: 1, inlineAssets: {} }, async (page) => {
      await page.setContent(html, { waitUntil: 'load' })
      return task(page)
    })
  }

  async function paginate(md: string, splitBy: SplitMode = 'auto') {
    return withPage(md, async (page) => {
      const { slices } = await computePageSlices(page, PAGE_HEIGHT, splitBy, 100, 16_000)
      const pages: { height: number; text: string; html: string }[] = []
      for (let i = 0; i < slices.length; i++) {
        const rect = await showPageSlice(page, slices[i]!, i + 1, slices.length)
        const content = await page.evaluate(() => {
          const visible = Array.from(document.querySelectorAll<HTMLElement>('.zf-prose > *')).filter(
            (el) => el.style.display !== 'none',
          )
          return {
            text: visible.map((el) => el.innerText).join('\n'),
            html: visible.map((el) => el.outerHTML).join('\n'),
          }
        })
        pages.push({ height: rect!.height, ...content })
      }
      return pages
    })
  }

  function expectComplete(pages: { height: number; text: string }[], marker: string, total: number) {
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) expect(page.height).toBeLessThanOrEqual(PAGE_HEIGHT + 60)
    const found = pages
      .flatMap((page) => page.text.match(new RegExp(`${marker}\\d+\\b`, 'g')) ?? [])
      .map((m) => Number(m.slice(marker.length)))
    // 每一项都恰好出现一次且顺序不变。
    expect(found).toEqual(Array.from({ length: total }, (_, i) => i))
  }

  beforeAll(async () => {
    await pool.warmup()
  })

  afterAll(async () => {
    await pool.shutdown()
    highlighter.dispose()
  })

  it('paginates long content wrapped in block HTML, keeping the wrapper style on every page', async () => {
    const body = Array.from({ length: 150 }, (_, i) => `item${i} 段落内容`).join('\n\n')
    const pages = await paginate(`<div align="center">\n\n${body}\n\n</div>`)
    expectComplete(pages, 'item', 150)
    for (const page of pages) expect(page.html).toContain('text-align: center')
  })

  it('paginates long code, lists, and tables nested inside containers', async () => {
    const code = Array.from({ length: 120 }, (_, i) => `row${i}`).join('\n')
    const inWrapper = await paginate(`<section>\n<div>\n\n\`\`\`txt\n${code}\n\`\`\`\n\n</div>\n</section>`)
    expectComplete(inWrapper, 'row', 120)

    const list = Array.from({ length: 80 }, (_, i) => `- row${i}`).join('\n')
    const inCallout = await paginate(`::: tip 标题\n${list}\n:::`)
    expectComplete(inCallout, 'row', 80)
    expect(inCallout.filter((page) => page.text.includes('标题'))).toHaveLength(1)

    const table = Array.from({ length: 80 }, (_, i) => `| row${i} | x |`).join('\n')
    expectComplete(await paginate(`<div>\n\n| a | b |\n| - | - |\n${table}\n\n</div>`), 'row', 80)
  })

  it('never splits a table through a merged cell and keeps every section', async () => {
    let row = 0
    const group = (size: number) =>
      Array.from(
        { length: size },
        (_, i) => `<tr>${i === 0 ? `<td rowspan="${size}">组</td>` : ''}<td>row${row++}</td></tr>`,
      ).join('\n')
    const body = (sizes: number[]) => `<tbody>\n${sizes.map(group).join('\n')}\n</tbody>`
    const source = [
      '<table>',
      '<caption>表题</caption>',
      '<tr><th>组名</th><th>条目</th></tr>',
      body([5, 7, 3, 9, 4, 6]),
      body([8, 1, 1, 12, 5]),
      '<tfoot><tr><td colspan="2">合计</td></tr></tfoot>',
      '</table>',
    ].join('\n')
    for (const md of [source, `::: tip 标题\n${source}\n:::`]) {
      const pages = await paginate(md)
      expectComplete(pages, 'row', row)
      for (const { html } of pages) {
        const rows = html.split('<tr>').slice(1).filter((tr) => tr.includes('row'))
        for (let i = 0; i < rows.length; ) {
          const size = Number(/<td [^>]*rowspan="(\d+)"/.exec(rows[i]!)?.[1] ?? NaN)
          expect(size, `每页都从完整的一组开始：${rows[i]}`).toBeGreaterThan(0)
          i += size
          expect(i).toBeLessThanOrEqual(rows.length)
        }
        expect(html).toContain('组名')
      }
      expect(pages.map(({ html }) => html.includes('表题'))).toEqual(pages.map((_, i) => i === 0))
      expect(pages.map(({ html }) => html.includes('合计'))).toEqual(
        pages.map((_, i) => i === pages.length - 1),
      )
    }
  })

  it('aligns cells through their row or section and keeps dividers next to merged cells', async () => {
    const styles = await withPage(
      '<table><tr align="center"><td>a</td><td align="right">b</td></tr>' +
        '<tr><td>c</td><td>d</td></tr></table>',
      (page) =>
        page.evaluate(() =>
          [...document.querySelectorAll('td')].map((cell) => getComputedStyle(cell).textAlign),
        ),
    )
    expect(styles).toEqual(['center', 'right', 'left', 'left'])
  })

  it('paginates long definition lists without stranding a term at the end of a page', async () => {
    const md = Array.from({ length: 90 }, (_, i) => `Term${i}\n: definition`).join('\n\n')
    const pages = await paginate(md)
    expectComplete(pages, 'Term', 90)
    for (const page of pages) expect(page.text.trim().endsWith('definition')).toBe(true)
  })

  it('splits very long single-line HTML blocks', async () => {
    const text = Array.from({ length: 600 }, (_, i) => `w${i} 内容，`).join('')
    expectComplete(await paginate(`<div>${text}</div>`), 'w', 600)
  })

  it('honours splitBy h2 and hr inside block HTML', async () => {
    const h2 = await paginate('<div align="center">\n\nintro\n\n## A\n\na\n\n## B\n\nb\n\n</div>', 'h2')
    expect(h2.map((page) => page.text.replace(/\s+/g, ' ').trim())).toEqual(['intro', 'A a', 'B b'])
    for (const page of h2) expect(page.html).toContain('text-align: center')

    const hr = await paginate('<div>\n<section>\n\none\n\n---\n\ntwo\n\n</section>\n</div>', 'hr')
    expect(hr.map((page) => page.text.trim())).toEqual(['one', 'two'])
  })

  it('keeps the line number and highlight of a code line that spans pages', async () => {
    const longLine = 'abcdefghij'.repeat(1200)
    const pages = await paginate(`\`\`\`txt showLineNumbers {2}\nfirst\n${longLine}\nlast\n\`\`\``)
    expect(pages.length).toBeGreaterThan(1)
    const all = pages.map((page) => page.html).join('\n')
    expect(all.match(/data-line="2"/g)).toHaveLength(1)
    const highlighted = pages.filter((page) => page.html.includes('zf-line-highlight'))
    const withLongLine = pages.filter((page) => page.html.includes('abcdefghij'))
    expect(withLongLine.length).toBeGreaterThan(1)
    expect(highlighted).toHaveLength(withLongLine.length)
  })

  it('keeps wide tables inside the page without squeezing short columns', async () => {
    const url = `https://example.com/${'a1b2c3d4'.repeat(22)}`
    const measure = (md: string) =>
      withPage(md, async (page) => {
        await fitOverflowingTables(page)
        return page.evaluate(() => {
          const table = document.querySelector('table')!
          const prose = document.querySelector('.zf-prose')!.getBoundingClientRect()
          return {
            overflow: Math.round(table.getBoundingClientRect().right - prose.right),
            nameLines: (() => {
              const range = document.createRange()
              range.selectNodeContents(table.querySelector('tbody td')!)
              return range.getClientRects().length
            })(),
          }
        })
      })

    const withUrl = await measure(`| Name | URL | Note |\n| - | - | - |\n| 网关 | ${url} | 右侧的列应完整可见 |`)
    expect(withUrl.overflow).toBeLessThanOrEqual(1)
    expect(withUrl.nameLines).toBe(1)

    const headers = Array.from({ length: 14 }, (_, i) => `identifier${i}x`)
    const manyColumns = await measure(
      `| ${headers.join(' | ')} |\n|${' - |'.repeat(14)}\n| ${headers.join(' | ')} |`,
    )
    expect(manyColumns.overflow).toBeLessThanOrEqual(1)
  })
})
