import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import { lineTextEnd, lineTextStart, scopeIndent } from './container-scan.js'
import { matchHtmlTag, trailingCloseTagStart } from './html-tag.js'
import { sanitizeTagAttributes } from './inline-html.js'
import { hasOddPrecedingBackslashes } from './latex-math.js'

type SectionTag = 'thead' | 'tbody' | 'tfoot'

interface TextBox {
  tag: 'caption' | 'th' | 'td'
  attrs: string
  text: string
}

interface Cell extends TextBox {
  colspan: number
  rowspan: number
  column: number
  /** 从上方行合并下来，一直占到所在分组的最后一行。 */
  spansToEnd: boolean
}

interface Row {
  attrs: string
  cells: Cell[]
}

interface Section {
  tag: SectionTag
  attrs: string
  /** 由直接写在 <table> 下的 <tr> 归拢而成，源码里没有对应标签。 */
  implicit: boolean
  rows: Row[]
}

interface HtmlTable {
  attrs: string
  caption: TextBox | null
  sections: Section[]
}

const TABLE_TAGS = new Set(['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'])
const TABLE_OPEN_RE = /^<table(?=[\s>]|$)/i

// 几百字节的 colspan 就能让浏览器分配上亿个格子，因此除单个属性的上限外还要限制整张表的规模。
const MAX_COLUMNS = 1000
const MAX_GRID_SLOTS = 100_000

/**
 * 取出从 startLine 到 </table> 的源码（已去掉引用、列表等外层前缀）。
 * 遇到下一个行首 <table 即放弃，因此各次扫描的范围互不重叠，大量未闭合的 <table> 仍是线性耗时。
 */
function collectTableSource(
  state: StateBlock,
  startLine: number,
  endLine: number,
): { source: string; closeLine: number } | null {
  const indent = scopeIndent(state, startLine)
  const lines: string[] = []
  for (let line = startLine; line < endLine; line++) {
    if (!state.isEmpty(line) && state.sCount[line]! < indent) return null
    const pos = lineTextStart(state, line)
    const max = lineTextEnd(state, line)
    const text = state.src.slice(pos, max)
    if (line > startLine && TABLE_OPEN_RE.test(text)) return null
    lines.push(text)
    if (trailingCloseTagStart(state.src, pos, max, 'table') !== -1) {
      return { source: lines.join('\n'), closeLine: line }
    }
  }
  return null
}

/** 找出单行内的行内代码区间，其中的标签是示例文字而不是表格结构。 */
function findCodeSpans(source: string): [start: number, end: number][] {
  const spans: [number, number][] = []
  if (!source.includes('`')) return spans
  const runs = Array.from(source.matchAll(/`+|\n/g), (match) => ({
    pos: match.index,
    len: match[0] === '\n' ? 0 : match[0].length,
  }))
  // 从后往前记下每段反引号之后、同一行内等长的下一段，避免逐个开头重扫。
  const closers = new Array<number>(runs.length).fill(-1)
  let nextByLen = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    const { len } = runs[i]!
    if (len === 0) {
      nextByLen = new Map()
      continue
    }
    closers[i] = nextByLen.get(len) ?? -1
    nextByLen.set(len, i)
  }
  for (let i = 0; i < runs.length; i++) {
    const closer = closers[i]!
    if (closer === -1 || hasOddPrecedingBackslashes(source, runs[i]!.pos)) continue
    spans.push([runs[i]!.pos, runs[closer]!.pos + runs[closer]!.len])
    i = closer
  }
  return spans
}

function readSpan(attrs: string, name: 'colspan' | 'rowspan'): number {
  // attrs 已经过清洗，属性值中的引号均被转义，不会误匹配到 title 等内容。
  return Number(new RegExp(` ${name}="(\\d+)"`).exec(attrs)?.[1] ?? 1)
}

/** 解析 <table>…</table>；标签未配对、层级不对、单元格外有文字或含 on* 属性时返回 null。 */
function parseTable(source: string): HtmlTable | null {
  const codeSpans = findCodeSpans(source)
  let codeIdx = 0
  let table: HtmlTable | null = null
  let section: Section | null = null
  let row: Row | null = null
  let box: TextBox | null = null
  let textStart = 0

  for (let lt = source.indexOf('<'), next = 0; lt !== -1; lt = source.indexOf('<', next)) {
    while (codeIdx < codeSpans.length && codeSpans[codeIdx]![1] <= lt) codeIdx++
    const code = codeSpans[codeIdx]
    if (code && code[0] < lt) {
      next = code[1]
      continue
    }
    const tag = matchHtmlTag(source, lt, source.length)
    if (!tag || !TABLE_TAGS.has(tag.name) || hasOddPrecedingBackslashes(source, lt)) {
      next = lt + 1
      continue
    }
    if (tag.selfClosing || (tag.closing && tag.attrs)) return null

    const text = source.slice(textStart, lt).trim()
    textStart = next = tag.end
    if (box) {
      if (!tag.closing || tag.name !== box.tag) return null
      box.text = text
      box = null
      continue
    }
    if (text) return null

    if (tag.closing) {
      if (tag.name === 'tr' && row) row = null
      else if (!row && section && !section.implicit && tag.name === section.tag) section = null
      else if (tag.name === 'table' && table && !row && (!section || section.implicit)) {
        return tag.end === source.length ? table : null
      } else return null
      continue
    }

    const attrs = sanitizeTagAttributes(tag.name, tag.attrs)
    if (attrs === null) return null
    if (tag.name === 'table') {
      if (table) return null
      table = { attrs, caption: null, sections: [] }
      continue
    }
    if (!table) return null

    if (tag.name === 'td' || tag.name === 'th') {
      if (!row) return null
      const cell: Cell = {
        tag: tag.name,
        attrs,
        text: '',
        colspan: readSpan(attrs, 'colspan'),
        rowspan: readSpan(attrs, 'rowspan'),
        column: 0,
        spansToEnd: false,
      }
      row.cells.push(cell)
      box = cell
    } else if (row) {
      return null
    } else if (tag.name === 'tr') {
      if (!section) {
        section = { tag: 'tbody', attrs: '', implicit: true, rows: [] }
        table.sections.push(section)
      }
      row = { attrs, cells: [] }
      section.rows.push(row)
    } else if (section && !section.implicit) {
      return null
    } else if (tag.name === 'caption') {
      if (table.caption) return null
      table.caption = box = { tag: 'caption', attrs, text: '' }
      section = null
    } else {
      section = { tag: tag.name as SectionTag, attrs, implicit: false, rows: [] }
      table.sections.push(section)
    }
  }
  return null
}

/** 没写 <thead> 时把开头全是 <th> 的行归为表头，使条纹底色和跨页重复表头与 Markdown 表格一致。 */
function promoteHeaderRows(table: HtmlTable): void {
  const [first] = table.sections
  if (first?.tag !== 'tbody' || first.attrs) return
  if (table.sections.some((section) => section.tag === 'thead')) return
  let count = 0
  while (
    count < first.rows.length &&
    first.rows[count]!.cells.length > 0 &&
    first.rows[count]!.cells.every((cell) => cell.tag === 'th')
  ) {
    count++
  }
  if (count === 0) return
  if (count === first.rows.length) {
    // 表头行直接写在 <table> 下、正文另用 <tbody> 包裹；整张表都是 <th> 时则没有表头可言。
    if (table.sections.some((section) => section !== first && section.tag === 'tbody')) {
      first.tag = 'thead'
    }
    return
  }
  const header = first.rows.slice(0, count)
  // 合并单元格不能跨越表头与正文，否则会被浏览器截断。
  if (header.some((row, i) => row.cells.some((cell) => i + cell.rowspan > count))) return
  first.rows = first.rows.slice(count)
  table.sections.unshift({ tag: 'thead', attrs: '', implicit: true, rows: header })
}

/** 按 HTML 规则计算每个单元格所在的列，返回总列数；没有单元格或规模超限时返回 0。 */
function layoutColumns(table: HtmlTable): number {
  let columns = 0
  let slots = 0
  for (const { rows } of table.sections) {
    // 每一列还要被上方的合并单元格占用多少行。
    const occupied: number[] = []
    for (let i = 0; i < rows.length; i++) {
      let column = 0
      for (const cell of rows[i]!.cells) {
        while (occupied[column]) column++
        const end = column + cell.colspan
        if (end > MAX_COLUMNS) return 0
        cell.column = column
        const rowspan = Math.min(cell.rowspan, rows.length - i)
        cell.spansToEnd = rowspan > 1 && i + rowspan === rows.length
        for (; column < end; column++) occupied[column] = Math.max(occupied[column] ?? 0, rowspan)
      }
      slots += occupied.length
      if (slots > MAX_GRID_SLOTS) return 0
      for (let c = 0; c < occupied.length; c++) if (occupied[c]! > 0) occupied[c]!--
    }
    columns = Math.max(columns, occupied.length)
  }
  return columns
}

function pushTag(state: StateBlock, tag: string, attrs: string, nesting: 1 | -1): void {
  const token = state.push(nesting === 1 ? 'zf_safe_block_open' : 'zf_safe_block_close', tag, nesting)
  token.block = true
  token.content = nesting === 1 ? `<${tag}${attrs}>` : `</${tag}>\n`
}

function pushTextBox(state: StateBlock, box: TextBox, className = ''): void {
  pushTag(state, box.tag, `${className ? ` class="${className}"` : ''}${box.attrs}`, 1)
  const token = state.push('inline', '', 0)
  token.content = box.text
  token.children = []
  pushTag(state, box.tag, '', -1)
}

function pushTable(state: StateBlock, table: HtmlTable, columns: number): void {
  pushTag(state, 'table', table.attrs, 1)
  if (table.caption) pushTextBox(state, table.caption)
  for (const section of table.sections) {
    pushTag(state, section.tag, section.attrs, 1)
    for (const { attrs, cells } of section.rows) {
      pushTag(state, 'tr', attrs, 1)
      cells.forEach((cell, i) => {
        // 有合并单元格时，行内首末单元格不一定在表格边缘，贴着底边的单元格也不一定在最后一行，
        // 模板里按 :first-child / :last-child 写的样式需要借助这些类名修正。
        const classes: string[] = []
        if (i === 0 && cell.column > 0) classes.push('zf-cell-not-first')
        if (i === cells.length - 1 && cell.column + cell.colspan < columns) {
          classes.push('zf-cell-not-last')
        }
        if (cell.spansToEnd) classes.push('zf-cell-last-row')
        pushTextBox(state, cell, classes.join(' '))
      })
      pushTag(state, 'tr', '', -1)
    }
    pushTag(state, section.tag, '', -1)
  }
  pushTag(state, 'table', '', -1)
}

export function htmlTablePlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'html_block',
    'zfolio_html_table',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      const pos = lineTextStart(state, startLine)
      if (state.src.charCodeAt(pos) !== 0x3c) return false
      if (!TABLE_OPEN_RE.test(state.src.slice(pos, Math.min(pos + 7, state.eMarks[startLine]!)))) {
        return false
      }

      const collected = collectTableSource(state, startLine, endLine)
      const table = collected && parseTable(collected.source)
      if (!table) return false
      promoteHeaderRows(table)
      const columns = layoutColumns(table)
      if (columns === 0) return false
      if (silent) return true

      pushTable(state, table, columns)
      state.line = collected.closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )
}
