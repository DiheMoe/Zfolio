import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseFenceMeta } from '../src/markdown/code-fence.js'
import { CodeHighlighter } from '../src/markdown/highlighter.js'
import { sanitizeSafeCssStyle } from '../src/markdown/inline-html.js'
import { MarkdownPipeline } from '../src/markdown/parser.js'

const highlighter = new CodeHighlighter()
const pipeline = new MarkdownPipeline(highlighter)

async function render(lines: string | string[]): Promise<string> {
  const md = Array.isArray(lines) ? lines.join('\n') : lines
  return (await pipeline.render(md, 'github-light', {})).html
}

function count(html: string, needle: string): number {
  return html.split(needle).length - 1
}

beforeAll(async () => {
  await pipeline.warmup(['github-light'])
})

afterAll(() => {
  highlighter.dispose()
})

describe('worst-case input stays linear', () => {
  const size = 60_000
  const cases: Record<string, string> = {
    'inline tag followed by spaces': `a <a${' '.repeat(size)}x`,
    'block tag followed by spaces': `<div${' '.repeat(size)}x`,
    'details tag followed by spaces': `<details${' '.repeat(size)}x`,
    'hr tag followed by spaces': `<hr${' '.repeat(size)}x`,
    'repeated </summary>': `<details><summary>${'</summary>'.repeat(size / 10)}x</details>`,
    'unclosed <div> lines': '<div>\n'.repeat(size / 6),
    'unclosed <details> lines': '<details>\n'.repeat(size / 10),
    'unclosed ::: lines': '::: tip\n'.repeat(size / 8),
    'unclosed <div> alternating with quotes': '<div>\n\n> <div>\n\n'.repeat(size / 16),
    'unclosed <div> alternating with lists': '- <div>\n\n<div>\n\n'.repeat(size / 16),
    'unclosed ++ openers': '++a '.repeat(size / 4),
    'unclosed braces in fence info': `\`\`\`ts ${'{'.repeat(size)}\na\n\`\`\``,
    'unclosed \\( inline': '\\( '.repeat(size / 3),
    'unclosed \\[ lines': '\\[\n'.repeat(size / 3),
    'unclosed \\[ lines in a list item': `- a\n\n${'  \\[\n'.repeat(size / 5)}`,
    'unclosed <svg> lines': '<svg>\n'.repeat(size / 6),
    'unclosed <svg> inline': 'a <svg> '.repeat(size / 8),
    'unclosed <svg> alternating with quotes': '<svg>\n\n> <svg>\n\n'.repeat(size / 16),
    'one </svg> followed by many tags': `<svg>\n<svg>\n</svg>\n${'<g>\n'.repeat(size / 4)}`,
    'many callouts': '> [!TIP]\n\n'.repeat((size * 3) / 10),
    'table tag followed by spaces': `<table${' '.repeat(size)}x`,
    'unclosed <table> lines': '<table>\n'.repeat(size / 8),
    'unclosed <table> with rows': '<table>\n<tr><td>a</td></tr>\n'.repeat(size / 28),
    'unclosed <table> alternating with quotes': '<table>\n\n> <table>\n\n'.repeat(size / 20),
    'unclosed <table> alternating with lists': '- <table>\n\n<table>\n\n'.repeat(size / 20),
    'one <table> followed by many lines': `<table>\n${'<tr>\n'.repeat(size / 5)}`,
    'unclosed cells in a closed table': `<table>${'<tr><td>'.repeat(size / 8)}</table>`,
    'unclosed code spans in table cells': `<table>\n${'<table>\n<tr><td>`\n'.repeat(size / 18)}</table>`,
    'code spans of growing length in a table': `<table><tr><td>${Array.from({ length: 340 }, (_, i) => '`'.repeat(i + 1)).join(' ')}</td></tr></table>`,
    'long run of backslashes': '\\'.repeat(size),
    'backslashes in a table cell': `<table><tr><td>${'\\'.repeat(size)}</td></tr></table>`,
    'huge colspans': `<table>${`<tr>${'<td colspan="1000"></td>'.repeat(50)}</tr>`.repeat(size / 1200)}</table>`,
    'growing rowspans': `<table>${'<tr><td rowspan="1000"></td></tr>'.repeat(size / 34)}</table>`,
    'unclosed <progress> inline': 'a <progress> '.repeat(size / 13),
    'unclosed <progress> before other closers': `${'<progress>'.repeat(size / 20)}${'</meter>'.repeat(size / 16)}`,
    'unclosed <meter> lines': '<meter value="1">\n'.repeat(size / 18),
    'closing gauge tag followed by spaces': `<progress>${`</progress${' '.repeat(60)}`.repeat(size / 70)}`,
    'escaped brackets in a sentence': 'a \\[b\\] '.repeat(size / 8),
    'unclosed \\[ in a sentence closed on a later line': `${'a \\[ '.repeat(size / 5)}\nb \\] c`,
    'formulas in a sentence': 'a \\[b=c\\] '.repeat(size / 100),
    'unclosed tags before \\[': `${'<a '.repeat(size / 3)}\\[x\\] b`,
    'spaces before a code annotation': `\`\`\`txt\nx${' '.repeat(size)}y // [!code ++]\n\`\`\``,
  }

  for (const [name, input] of Object.entries(cases)) {
    it(name, async () => {
      const started = performance.now()
      await render(input)
      // 修复前这些输入需要数秒到数分钟；线性实现通常在 200ms 内，阈值留足 CI 余量。
      expect(performance.now() - started).toBeLessThan(2000)
    })
  }
})

describe('::: containers', () => {
  it('nests containers that use more colons on the outside', async () => {
    const html = await render([
      ':::: tip Outer',
      '::: warning Inner',
      'inner text',
      ':::',
      'outer text',
      '::::',
      '',
      'after',
    ])
    expect(html).toContain('zf-callout--tip')
    expect(html).toContain('zf-callout--warning')
    expect(html).not.toContain(':::')
    expect(html.indexOf('outer text')).toBeLessThan(html.lastIndexOf('</aside>'))
    expect(html.indexOf('after')).toBeGreaterThan(html.lastIndexOf('</aside>'))
  })

  it('still nests containers with equal colon counts and tolerates an unclosed inner one', async () => {
    const equal = await render(['::: tip', '::: warning', 'x', ':::', 'y', ':::'])
    expect(count(equal, '<aside')).toBe(2)
    expect(equal).not.toContain(':::')

    const unclosedInner = await render([':::: tip', '::: warning', 'x', '::::'])
    expect(count(unclosedInner, '<aside')).toBe(1)
    expect(unclosedInner).toContain('zf-callout--tip')
  })

  it('ignores ::: inside fenced code, but not when the fence is never closed', async () => {
    const fenced = await render([
      '::: tip',
      '```md',
      'closing marker:',
      ':::',
      '```',
      'tail',
      ':::',
      '',
      '**after**',
    ])
    expect(count(fenced, '<aside')).toBe(1)
    expect(fenced.indexOf('tail')).toBeLessThan(fenced.indexOf('</aside>'))
    expect(fenced).toContain('<strong>after</strong>')

    const unclosed = await render(['::: tip', '```js', 'const a = 1', ':::', '', '**after**'])
    expect(count(unclosed, '<aside')).toBe(1)
    expect(unclosed).toContain('<strong>after</strong>')
  })

  it('interrupts a list item paragraph and stays inside its own list item', async () => {
    const lazy = await render(['- item', '::: tip', 'x', ':::'])
    expect(lazy.indexOf('</ul>')).toBeLessThan(lazy.indexOf('<aside'))

    const nested = await render(['- ::: tip', '  in item', '', 'outside', ':::'])
    expect(nested).not.toContain('<aside')
    expect(nested.indexOf('</ul>')).toBeLessThan(nested.indexOf('outside'))
  })
})

describe('block HTML containers', () => {
  it('ignores tags inside fenced samples when looking for the closing tag', async () => {
    const html = await render([
      '<div style="color: red">',
      '',
      '```html',
      '<div>',
      '```',
      '',
      '</div>',
      '',
      '**after**',
    ])
    expect(html).toContain('style="color: red"')
    expect(html).not.toContain('<p>&lt;/div&gt;</p>')
    expect(html).toContain('<strong>after</strong>')
  })

  it('emits a div for a multi-line <p align> so the alignment survives', async () => {
    const html = await render(['<p align="center">', 'Centered **text**', '</p>'])
    expect(html).toContain('<div class="zf-html-block" style="text-align: center">')
    expect(html).not.toMatch(/<p[^>]*>\s*<p>/)
    expect(await render('<p align="center">one line</p>')).toContain(
      '<p class="zf-html-text" style="text-align: center">one line</p>',
    )
  })

  it('renders several or nested block tags written on one line', async () => {
    const siblings = await render('<div>a</div><div align="right">b</div>')
    expect(siblings).not.toContain('&lt;')
    expect(count(siblings, '<div')).toBe(2)

    const nested = await render('<div><p>a</p><p>**b**</p></div>')
    expect(nested).not.toContain('&lt;')
    expect(nested).toContain('<strong>b</strong>')

    expect(await render('<div>use `</div>` here</div>')).toContain('<code>&lt;/div&gt;</code>')
    expect(await render('<div>a<div onclick="x()">b</div></div>')).not.toContain('<div onclick')
  })

  it('centers <center> with or without other attributes', async () => {
    expect(await render('<center>x</center>')).toContain('text-align: center')
    expect(await render('<center title="t">x</center>')).toContain('text-align: center')
  })

  it('only allows known CSS functions in inline styles', () => {
    expect(sanitizeSafeCssStyle('background: image-set("http://evil.test/a.png" 1x)')).toBe('')
    expect(sanitizeSafeCssStyle('background: IMAGE-SET ("http://evil.test/a.png" 1x)')).toBe('')
    expect(sanitizeSafeCssStyle('background: url(http://evil.test/a.png)')).toBe('')
    expect(sanitizeSafeCssStyle('background: linear-gradient(90deg, rgba(0, 0, 0, 0.5), #fff)')).toBe(
      'background: linear-gradient(90deg, rgba(0, 0, 0, 0.5), #fff)',
    )
    expect(sanitizeSafeCssStyle('width: calc((100% - 2px) * (1 / 3))')).toBe(
      'width: calc((100% - 2px) * (1 / 3))',
    )
  })
})

describe('HTML tables', () => {
  const SAMPLE = [
    '<table>',
    '<tr><th rowspan="2">区域</th><th colspan="2">资源</th></tr>',
    '<tr><th>CPU</th><th>内存</th></tr>',
    '<tr><td rowspan="2">华东</td><td>8C</td><td>16G</td></tr>',
    '<tr><td>16C</td><td>32G</td></tr>',
    '</table>',
  ]

  it('renders merged cells and treats leading <th> rows as the header', async () => {
    const html = await render(SAMPLE)
    expect(html).not.toContain('&lt;')
    const [head, body] = html.split('</thead>')
    expect(count(head!, '<tr>')).toBe(2)
    expect(count(body!, '<tr>')).toBe(2)
    expect(head).toContain('<th class="zf-cell-last-row" rowspan="2">区域</th>')
    expect(head).toContain('<th colspan="2">资源</th>')
    expect(body).toContain('<td class="zf-cell-last-row" rowspan="2">华东</td>')
    expect(await render(SAMPLE.join(''))).toBe(html)

    const separateBody = await render(
      '<table><tr><th>a</th></tr><tbody><tr><td>b</td></tr></tbody></table>',
    )
    expect(separateBody.indexOf('a</th>')).toBeLessThan(separateBody.indexOf('</thead>'))
    expect(await render('<table><tr><th>a</th></tr></table>')).not.toContain('<thead>')
    expect(
      await render('<table><tr><th rowspan="2">a</th></tr><tr><td>b</td></tr></table>'),
    ).not.toContain('<thead>')
  })

  it('supports every table section and parses inline Markdown in cells', async () => {
    const html = await render([
      '<table title="t">',
      '<caption>**标题**</caption>',
      '<thead><tr><th align="right">a</th><th>b</th></tr></thead>',
      '<tbody>',
      '  <tr>',
      '    <td>',
      '',
      '      **粗** `<td>` \\| \\<tr> <kbd>F5</kbd>',
      '',
      '    </td>',
      '    <td style="color: red; position: fixed">$x^2$</td>',
      '  </tr>',
      '</tbody>',
      '<tfoot><tr><td colspan="2">合计</td></tr></tfoot>',
      '</table>',
      '',
      '**after**',
    ])
    expect(html).toContain('<table title="t">')
    expect(html).toContain('<caption><strong>标题</strong></caption>')
    expect(html).toContain('<th style="text-align: right">a</th>')
    expect(html).toContain('<td><strong>粗</strong> <code>&lt;td&gt;</code> | &lt;tr&gt; <kbd>F5</kbd></td>')
    expect(html).toContain('<td style="color: red"><span class="katex">')
    expect(html).toContain('<tfoot><tr><td colspan="2">合计</td>')
    expect(html).toContain('<strong>after</strong>')
  })

  it('works inside containers, lists, and quotes, and interrupts a paragraph', async () => {
    const table = ['<table>', '<tr><td>x</td></tr>', '</table>']
    for (const lines of [
      ['::: tip', ...table, ':::'],
      ['<div>', ...table, '</div>'],
      ['- item', '', ...table.map((line) => `  ${line}`)],
      table.map((line) => `> ${line}`),
      ['text', ...table, 'text'],
    ]) {
      const html = await render(lines)
      expect(count(html, '<table>'), html).toBe(1)
      expect(html).not.toContain('&lt;')
    }
  })

  it('only accepts positive spans within the limit and drops unknown attributes', async () => {
    const cell = async (attrs: string) =>
      /<td[^>]*>/.exec(await render(`<table><tr><td ${attrs}>x</td></tr></table>`))![0]
    expect(await cell('colspan="2" rowspan=\'3\'')).toBe('<td colspan="2" rowspan="3">')
    expect(await cell('colspan=1000')).toBe('<td colspan="1000">')
    for (const value of ['0', '-1', '1.5', '2x', '', '1001', '99999999999', '100%']) {
      expect(await cell(`colspan="${value}" rowspan="${value}"`), value).toBe('<td>')
    }
    expect(await cell('width="9" class="a" id="b" nowrap colspan="2"')).toBe('<td colspan="2">')
    expect(await render('<table align="center" style="width: 50%"><tr><td>x</td></tr></table>')).toContain(
      '<table style="margin-left: auto; margin-right: auto; width: 50%">',
    )
    expect(await render('<table colspan="2"><tr rowspan="2"><td>x</td></tr></table>')).not.toMatch(/span=/)
  })

  it('shows the source when tags are unbalanced, misplaced, or carry event handlers', async () => {
    for (const source of [
      '<table><tr><td>x</td></tr>',
      '<table><tr><td>x</tr></table>',
      '<table><tr><td>x</td></table>',
      '<table><tr><td>x</td></tr></tbody></table>',
      '<table><tbody><tr><td>x</td></tr></table>',
      '<table><td>x</td></table>',
      '<table>stray<tr><td>x</td></tr></table>',
      '<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>',
      '<table><tr><td>x</td></tr></table> tail',
      '<table><tr><td/></tr></table>',
      '<table></table>',
      '<table onclick="x()"><tr><td>x</td></tr></table>',
      '<table><tr ONCLICK=x()><td>x</td></tr></table>',
      '<table><tr><td colspan="2" onmouseover="x()">x</td></tr></table>',
    ]) {
      const html = await render(source)
      expect(html, source).toContain('&lt;table')
      expect(html, source).not.toMatch(/<(?:table|tr|td)\b/)
    }
  })

  it('leaves later content alone when a table is never closed', async () => {
    const html = await render(['<table>', '<tr><td>a', '', ...SAMPLE, '', '**after**'])
    expect(count(html, '<table>')).toBe(1)
    expect(html).toContain('<strong>after</strong>')
  })

  it('marks row ends that are not at the table edge', async () => {
    const html = await render(
      '<table><tr><td>a</td><td>b</td><td rowspan="2">c</td></tr><tr><td>d</td><td>e</td></tr></table>',
    )
    expect(html).toContain('<td class="zf-cell-not-last">e</td>')
    expect(count(html, 'zf-cell-not')).toBe(1)
    expect(html).toContain('<td class="zf-cell-last-row" rowspan="2">c</td>')
    expect(await render(SAMPLE)).toContain('<td class="zf-cell-not-first">16C</td>')
  })
})

describe('<progress> and <meter>', () => {
  it('renders both with numeric attributes only', async () => {
    expect(await render('<progress value="87" max="100"></progress>')).toBe(
      '<p><progress value="87" max="100"></progress></p>\n',
    )
    expect(await render('CPU：<meter value="0.72">72%</meter>')).toBe(
      '<p>CPU：<meter value="0.72">72%</meter></p>\n',
    )
    expect(
      await render('<meter min="-1" max=10 low=\'2\' high=".5" optimum="3" value="1.25"></meter>'),
    ).toContain('<meter min="-1" max="10" low="2" high=".5" optimum="3" value="1.25"></meter>')
    expect(
      await render('<progress value="1x" max="1e9" style="width: 9px" title="t" class="a"></progress>'),
    ).toBe('<p><progress></progress></p>\n')
    expect(await render('a <progress value="1"/> b')).toContain('a <progress value="1"></progress> b')
  })

  it('shows the source when unclosed or carrying event handlers, keeping the following text', async () => {
    for (const source of [
      '<progress value="1"> **after**',
      '<progress value="1"></meter> **after**',
      '</progress> **after**',
      '<meter value="1" onclick="x()">1</meter> **after**',
    ]) {
      const html = await render(source)
      expect(html, source).not.toMatch(/<\/?(?:progress|meter)/)
      expect(html, source).toContain('<strong>after</strong>')
    }
    expect(await render('<progress value="1"><b onclick="x()">1</progress>')).not.toContain('<b')
  })
})

describe('escaped brackets versus \\[…\\] math', () => {
  it('treats \\[…\\] with text on both sides as escaped brackets', async () => {
    expect(await render('文字 \\[非链接\\] 文字')).toBe('<p>文字 [非链接] 文字</p>\n')
    expect(await render('\\*原样\\* · \\[非链接\\] · \\#非标题')).toBe('<p>*原样* · [非链接] · #非标题</p>\n')
    expect(await render('⚠️ \\[注意\\] 请先备份')).toContain('[注意]')
    expect(await render('a \\[b\\] c \\[d\\] e')).toBe('<p>a [b] c [d] e</p>\n')
    expect(await render('上一行\na \\[b\\] c\n下一行')).toContain('a [b] c')
  })

  it('keeps every other form as math', async () => {
    for (const source of [
      '结果是 \\[\\frac{1}{2}\\] 这样',
      '解得 \\[x^2 = 1\\] 所以成立',
      '其中 \\[a_1\\] 是首项',
      '已知 \\[a=b\\] 成立',
      '\\[x^2\\]',
      '公式 \\[x^2\\]',
      '公式为 \\[x^2\\]。',
      '\\[x^2\\] 是公式',
      '**\\[x^2\\]**',
      '上一行\n\\[x^2\\]\n下一行',
      '前文\n公式 \\[x^2\\]\n后文',
      '前文 \\[\nx^2\n\\] 后文',
      '| a |\n|---|\n| \\[x^2\\] |',
    ]) {
      expect(count(await render(source), 'katex-display'), source).toBe(1)
    }
    expect(count(await render('前 \\(x\\) 中 \\(y\\) 后'), '<span class="katex">')).toBe(2)
  })
})

describe('inline SVG and bracket math', () => {
  it('pairs nested, multi-line, and consecutive SVG blocks', async () => {
    const html = await render([
      '<svg viewBox="0 0 9 9">',
      '  <!-- </svg> -->',
      '  <svg x="1"><rect width="1" height="1"/></svg>',
      '</svg>',
      '',
      '> <svg viewBox="0 0 8 8">',
      '> <rect width="2" height="2"/>',
      '> </svg>',
      '',
      '<svg viewBox="0 0 7 7"></svg> 同行文字',
    ])
    expect(count(html, '<figure class="zf-svg">')).toBe(2)
    expect(count(html, '<span class="zf-svg-inline">')).toBe(1)
    expect(html).not.toContain('&lt;svg')
  })

  it('keeps an unclosed opener literal without affecting later content', async () => {
    const svg = await render('<svg>\n\n<svg viewBox="0 0 9 9"><rect width="1" height="1"/></svg>')
    expect(svg).toContain('&lt;svg&gt;')
    expect(count(svg, '<figure class="zf-svg">')).toBe(1)

    const math = await render('\\(a 与 \\[b\n\n\\[\nx^2\n\\]\n\n\\(y\\)')
    expect(count(math, 'katex-display')).toBe(1)
    expect(math).toContain('(a 与 [b')
  })
})

describe('++underline++', () => {
  it('leaves increment operators alone', async () => {
    for (const text of [
      '在 C 语言中 ++i 和 i++ 的区别',
      '++count 与 count++ 不同',
      '先 ++i 再 j++',
      '++i; total++',
      '++i, ++j, k++',
      'i++ 和 ++i',
    ]) {
      expect(await render(text), text).toBe(`<p>${text}</p>\n`)
    }
  })

  it('still underlines words, phrases, and text after a stray opener', async () => {
    expect(await render('++hello world++')).toContain('<ins>hello world</ins>')
    expect(await render('++i++')).toContain('<ins>i</ins>')
    expect(await render('先 ++i 再看 ++重点++')).toBe('<p>先 ++i 再看 <ins>重点</ins></p>\n')
    expect(await render('++含 `a++b` 代码++')).toContain('<ins>含 <code>a++b</code> 代码</ins>')
  })
})

describe('definition lists', () => {
  it('does not swallow content after the enclosing list item', async () => {
    const html = await render(['- Term', '  : def', '', 'Outside', ': outside def'])
    expect(count(html, '<dl>')).toBe(2)
    expect(html.indexOf('</ul>')).toBeLessThan(html.indexOf('Outside'))
  })

  it('still interrupts a list item paragraph and keeps multiple terms together', async () => {
    const lazy = await render(['- item', 'Term', ': def'])
    expect(lazy.indexOf('</ul>')).toBeLessThan(lazy.indexOf('<dl>'))
    const multi = await render(['A', ': a1', ': a2', '', 'B', ': b1'])
    expect(count(multi, '<dl>')).toBe(1)
    expect(count(multi, '<dd>')).toBe(3)
  })
})

describe('code fence metadata', () => {
  it('parses line ranges with spaces, without a language, and next to other markers', () => {
    expect(parseFenceMeta('ts{1, 3}')).toMatchObject({ lang: 'ts', highlightLines: new Set([1, 3]) })
    expect(parseFenceMeta('{2}')).toMatchObject({ lang: '', highlightLines: new Set([2]) })
    expect(parseFenceMeta('ts{1-2}:line-numbers=5')).toMatchObject({
      lang: 'ts',
      highlightLines: new Set([1, 2]),
      showLineNumbers: true,
      startLine: 5,
    })
    expect(parseFenceMeta('ts:line-numbers {1} title="a {2}.ts"')).toMatchObject({
      lang: 'ts',
      title: 'a {2}.ts',
      highlightLines: new Set([1]),
      showLineNumbers: true,
    })
    expect(parseFenceMeta('{1} showLineNumbers')).toMatchObject({ lang: '', showLineNumbers: true })
    expect(parseFenceMeta('{r}').lang).toBe('{r}')
  })

  it('colors diff lines whose content starts with -- or ++ but not file headers', async () => {
    const html = await render([
      '```diff',
      '--- a/x.sql',
      '+++ b/x.sql',
      '--- old comment',
      '+-- new comment',
      '```',
    ])
    expect(count(html, 'zf-line-del')).toBe(1)
    expect(count(html, 'zf-line-add')).toBe(1)
    expect(count(await render('```diff\n+++i;\n```'), 'zf-line-add')).toBe(1)
  })
})

describe('syntax highlighting', () => {
  const colored = (html: string) => count(html, 'style="color:')

  it('highlights embedded languages regardless of what was rendered before', async () => {
    const samples = [
      '````markdown\n```java\npublic class A { int x = 1; }\n```\n````',
      '```vue\n<script lang="tsx">\nconst a: number = 1\n</script>\n<style lang="scss">\n$c: red;\n.a { .b { color: $c; } }\n</style>\n```',
    ]
    for (const sample of samples) {
      const fresh = new CodeHighlighter()
      try {
        const freshPipeline = new MarkdownPipeline(fresh)
        const first = (await freshPipeline.render(sample, 'github-light', {})).html
        for (const lang of ['java', 'tsx', 'scss', 'kotlin']) await fresh.ensureLang(lang)
        const second = (await freshPipeline.render(sample, 'github-light', {})).html
        expect(first).toBe(second)
        expect(colored(first)).toBeGreaterThan(8)
      } finally {
        fresh.dispose()
      }
    }
  })

  it('treats inherited object property names as unknown languages and themes', async () => {
    for (const lang of ['constructor', '__proto__', 'toString']) {
      expect(await render(`\`\`\`${lang}\nx\n\`\`\``)).toContain('language-plaintext')
      expect((await highlighter.tokenize('x', lang, 'github-light')).resolvedLang).toBe('plaintext')
    }
    await expect(highlighter.ensureTheme('constructor')).rejects.toThrow('不支持的代码高亮主题')
  })
})
