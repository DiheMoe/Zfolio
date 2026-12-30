import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { escapeHtml } from '../domain/html-escape.js'
import {
  findContainerClose,
  lineTextEnd,
  lineTextStart,
  SAFE_BLOCK_TAGS,
} from './container-scan.js'
import { matchHtmlTag, trailingCloseTagStart } from './html-tag.js'
import { lowerBound } from './lower-bound.js'

/** 内部是块级内容的安全 HTML 容器，分页时可按子块拆分。 */
export const HTML_BLOCK_CLASS = 'zf-html-block'
/** 内部只有行内内容的安全 HTML 块，分页时按长段落拆分。 */
export const HTML_TEXT_CLASS = 'zf-html-text'

const MAX_SAME_LINE_DEPTH = 32
const VOID_INLINE_TAGS = new Set(['br', 'wbr'])

const SAFE_INLINE_TAGS = new Set([
  'span',
  'kbd',
  'sup',
  'sub',
  'mark',
  'del',
  's',
  'u',
  'ins',
  'b',
  'i',
  'strong',
  'em',
  'small',
  'abbr',
  'code',
  'font',
  'q',
  'cite',
  'var',
  'samp',
  'time',
  'ruby',
  'rt',
  'rp',
])

const GAUGE_TAGS = new Set(['progress', 'meter'])
const GAUGE_ATTRIBUTES = new Set(['value', 'max', 'min', 'low', 'high', 'optimum'])
const GAUGE_NUMBER_RE = /^-?(?:\d{1,15}(?:\.\d{1,15})?|\.\d{1,15})$/

/** colspan / rowspan 的上限，超出的值按未填写处理。 */
const MAX_TABLE_SPAN = 1000

const SAFE_CSS_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'opacity',
  'font-size',
  'font-weight',
  'font-style',
  'font-family',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-decoration-color',
  'text-decoration-style',
  'text-underline-offset',
  'text-transform',
  'text-indent',
  'white-space',
  'word-break',
  'overflow-wrap',
  'vertical-align',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-width',
  'border-style',
  'border-radius',
  'box-shadow',
  'width',
  'max-width',
  'min-width',
  'height',
  'max-height',
  'min-height',
  'box-sizing',
  'overflow',
  'display',
  'gap',
  'row-gap',
  'column-gap',
  'align-items',
  'justify-content',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'flex-direction',
  'flex-wrap',
  'grid-template-columns',
  'grid-column',
  'grid-row',
])

const SAFE_DISPLAY_VALUES = new Set([
  'inline',
  'inline-block',
  'block',
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'none',
])

const SAFE_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify'])
const TABLE_ALIGN_STYLES: Record<string, string | undefined> = {
  center: 'margin-left: auto; margin-right: auto',
  right: 'margin-left: auto',
}
const UNSAFE_CSS_VALUE_RE = /(?:@import|javascript:|vbscript:|data:|behavior|-moz-binding|\\|[<>{};])/i
const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i

// 用白名单而不是只拦 url(：image-set()、src()、cross-fade() 等同样能引用外部资源。
const SAFE_CSS_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix',
  'var',
  'calc',
  'min',
  'max',
  'clamp',
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  'repeating-radial-gradient',
  'repeating-conic-gradient',
  'minmax',
  'repeat',
  'fit-content',
])

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function usesOnlySafeCssFunctions(value: string): boolean {
  let prevParen = -1
  for (let paren = value.indexOf('('); paren !== -1; paren = value.indexOf('(', paren + 1)) {
    let end = paren
    while (end > prevParen + 1 && /\s/.test(value[end - 1]!)) end--
    let start = end
    while (start > prevParen + 1 && /[\w-]/.test(value[start - 1]!)) start--
    const name = value.slice(start, end).toLowerCase()
    // calc() 内允许出现 `(`、`* (`、`- (` 这类纯分组括号。
    if (/[a-z]/.test(name) && !SAFE_CSS_FUNCTIONS.has(name)) return false
    prevParen = paren
  }
  return true
}

export function sanitizeSafeCssStyle(raw: string): string {
  const safeParts: string[] = []
  for (const decl of raw.split(';')) {
    const colon = decl.indexOf(':')
    if (colon === -1) continue
    const prop = decl.slice(0, colon).trim().toLowerCase()
    const val = decl.slice(colon + 1).trim()
    if (!prop || !val) continue
    if (!SAFE_CSS_PROPERTIES.has(prop)) continue
    if (UNSAFE_CSS_VALUE_RE.test(val) || !usesOnlySafeCssFunctions(val)) continue
    if (prop === 'display' && !SAFE_DISPLAY_VALUES.has(val.toLowerCase())) continue
    safeParts.push(`${prop}: ${val}`)
  }
  return safeParts.join('; ')
}

function* iterateAttributes(rawAttrs: string): Generator<[name: string, value: string]> {
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    yield [match[1]!.toLowerCase(), (match[2] ?? match[3] ?? match[4] ?? '').trim()]
  }
}

function sanitizeGaugeAttributes(rawAttrs: string): string | null {
  const safe = new Map<string, string>()
  for (const [name, val] of iterateAttributes(rawAttrs)) {
    if (name.startsWith('on')) return null
    if (GAUGE_ATTRIBUTES.has(name) && GAUGE_NUMBER_RE.test(val)) safe.set(name, val)
  }
  return Array.from(safe, ([name, val]) => ` ${name}="${val}"`).join('')
}

/** 返回可直接拼入开标签的安全属性；含 on* 事件属性时返回 null，由调用方整体按原文显示。 */
export function sanitizeTagAttributes(tag: string, rawAttrs: string): string | null {
  const isCell = tag === 'td' || tag === 'th'
  const spans = new Map<string, number>()
  let styleStr = ''
  let extraStyle = ''
  let titleVal = ''
  let alignVal = ''

  for (const [name, val] of iterateAttributes(rawAttrs)) {
    if (name.startsWith('on')) return null

    if (name === 'style') {
      styleStr = sanitizeSafeCssStyle(val)
    } else if (name === 'title' && val.length > 0 && val.length <= 200) {
      titleVal = val
    } else if (name === 'align' && SAFE_ALIGN_VALUES.has(val.toLowerCase())) {
      alignVal = val.toLowerCase()
    } else if (tag === 'font' && name === 'color' && SAFE_COLOR_RE.test(val)) {
      extraStyle = extraStyle ? `${extraStyle}; color: ${val}` : `color: ${val}`
    } else if (isCell && (name === 'colspan' || name === 'rowspan') && /^\d{1,6}$/.test(val)) {
      const span = Number(val)
      if (span >= 1 && span <= MAX_TABLE_SPAN) spans.set(name, span)
    }
  }

  if (tag === 'center' && !alignVal && !styleStr.includes('text-align')) alignVal = 'center'
  // <table> 上的 align 指表格自身的位置，其余标签指内部文字的对齐方式。
  const alignStyle = tag === 'table' ? TABLE_ALIGN_STYLES[alignVal] : alignVal && `text-align: ${alignVal}`
  if (alignStyle) extraStyle = extraStyle ? `${extraStyle}; ${alignStyle}` : alignStyle

  const combinedStyle = [extraStyle, styleStr].filter(Boolean).join('; ')
  let out = ''
  if (combinedStyle) out += ` style="${escapeAttr(combinedStyle)}"`
  if (titleVal) out += ` title="${escapeAttr(titleVal)}"`
  for (const [name, span] of spans) out += ` ${name}="${span}"`
  return out
}

interface BlockPiece {
  type: 'open'
  tag: string
  attrs: string
  hasBlocks: boolean
  hasText: boolean
}

type SameLinePiece = BlockPiece | { type: 'close'; open: BlockPiece } | { type: 'text'; content: string }

function newBlockPiece(tag: string, attrs: string): BlockPiece {
  return { type: 'open', tag, attrs, hasBlocks: false, hasText: false }
}

/** 解析写在同一行内的一个或多个（可嵌套的）块级标签；结构不完整或含歧义时返回 null。 */
function parseSameLineBlocks(line: string): SameLinePiece[] | null {
  if (line.includes('`')) return null
  const pieces: SameLinePiece[] = []
  const stack: BlockPiece[] = []
  let textStart = 0

  for (let lt = line.indexOf('<'); lt !== -1; ) {
    const tag = matchHtmlTag(line, lt, line.length)
    if (!tag || !SAFE_BLOCK_TAGS.has(tag.name)) {
      lt = line.indexOf('<', lt + 1)
      continue
    }

    const parent = stack[stack.length - 1]
    const text = line.slice(textStart, lt).trim()
    if (text) {
      if (!parent) return null
      parent.hasText = true
      pieces.push({ type: 'text', content: text })
    }

    if (tag.closing) {
      if (parent?.tag !== tag.name) return null
      stack.pop()
      pieces.push({ type: 'close', open: parent })
    } else {
      const attrs = sanitizeTagAttributes(tag.name, tag.attrs)
      if (attrs === null || tag.selfClosing || stack.length >= MAX_SAME_LINE_DEPTH) return null
      if (parent) parent.hasBlocks = true
      const open = newBlockPiece(tag.name, attrs)
      stack.push(open)
      pieces.push(open)
    }
    textStart = tag.end
    lt = line.indexOf('<', tag.end)
  }

  if (stack.length > 0 || line.slice(textStart).trim()) return null
  return pieces
}

function outputTagFor(piece: BlockPiece): string {
  // <p> 不能包含块级元素，浏览器会提前闭合外层 <p> 并丢掉它的样式。
  if (piece.tag === 'center' || (piece.tag === 'p' && piece.hasBlocks)) return 'div'
  return piece.tag
}

function pushBlockOpen(state: StateBlock, piece: BlockPiece): void {
  const tag = outputTagFor(piece)
  let cls = ''
  if (piece.hasBlocks && !piece.hasText) cls = ` class="${HTML_BLOCK_CLASS}"`
  else if (piece.hasText && !piece.hasBlocks) cls = ` class="${HTML_TEXT_CLASS}"`
  const token = state.push('zf_safe_block_open', tag, 1)
  token.block = true
  token.content = `<${tag}${cls}${piece.attrs}>${piece.hasBlocks ? '\n' : ''}`
}

function pushBlockClose(state: StateBlock, piece: BlockPiece): void {
  const tag = outputTagFor(piece)
  const token = state.push('zf_safe_block_close', tag, -1)
  token.block = true
  token.content = `</${tag}>\n`
}

function pushInline(state: StateBlock, content: string): void {
  const token = state.push('inline', '', 0)
  token.content = content
  token.children = []
}

function tokenizeContainerBody(state: StateBlock, bodyStart: number, closeLine: number): void {
  const oldParentType = state.parentType
  const oldLineMax = state.lineMax
  state.parentType = 'blockquote'
  state.lineMax = closeLine
  state.md.block.tokenize(state, bodyStart, closeLine)
  state.parentType = oldParentType
  state.lineMax = oldLineMax
}

function pushDetailsOpen(state: StateBlock, summary: string, startLine: number, endLine: number): void {
  const openTok = state.push('zf_details_open', 'details', 1)
  openTok.block = true
  openTok.map = [startLine, endLine]
  if (summary) {
    const sumOpen = state.push('zf_summary_open', 'summary', 1)
    sumOpen.block = true
    pushInline(state, summary)
    const sumClose = state.push('zf_summary_close', 'summary', -1)
    sumClose.block = true
  }
  const bodyOpen = state.push('zf_details_body_open', 'div', 1)
  bodyOpen.block = true
}

function pushDetailsClose(state: StateBlock): void {
  const bodyClose = state.push('zf_details_body_close', 'div', -1)
  bodyClose.block = true
  const closeTok = state.push('zf_details_close', 'details', -1)
  closeTok.block = true
}

/** 解析开头的 <summary>…</summary>，返回标题与剩余文本。 */
function splitLeadingSummary(text: string): { summary: string; rest: string } | null {
  const open = matchHtmlTag(text, 0, text.length)
  if (open?.name !== 'summary' || open.closing || open.selfClosing || open.attrs) return null
  const close = /<\/summary\s*>/i.exec(text.slice(open.end))
  if (!close) return null
  const closeStart = open.end + close.index
  return {
    summary: text.slice(open.end, closeStart).trim(),
    rest: text.slice(closeStart + close[0].length).trim(),
  }
}

interface GaugeCloser {
  name: string
  start: number
  end: number
}

// 每段行内文本只收集一次闭合标签，避免大量未闭合的 <progress> 都重扫到文末。
const gaugeClosers = new WeakMap<StateInline, GaugeCloser[]>()

function findGaugeCloser(state: StateInline, from: number): GaugeCloser | null {
  let closers = gaugeClosers.get(state)
  if (!closers) {
    closers = Array.from(state.src.matchAll(/<\/(progress|meter)\s*>/gi), (match) => ({
      name: match[1]!.toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    }))
    gaugeClosers.set(state, closers)
  }
  const found = closers[lowerBound(closers.length, (i) => closers[i]!.start, from)]
  return found && found.end <= state.posMax ? found : null
}

export function safeInlineHtmlPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'html_block',
    'zfolio_safe_details',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      const pos = lineTextStart(state, startLine)
      const max = lineTextEnd(state, startLine)
      const tag = matchHtmlTag(state.src, pos, max)
      if (tag?.name !== 'details' || tag.closing || tag.selfClosing) return false

      const sameLineClose = trailingCloseTagStart(state.src, tag.end, max, 'details')
      if (sameLineClose !== -1) {
        if (silent) return true
        const content = state.src.slice(tag.end, sameLineClose).trim()
        const split = splitLeadingSummary(content)
        const body = split ? split.rest : content

        pushDetailsOpen(state, split?.summary ?? '', startLine, startLine + 1)
        if (body) {
          const pOpen = state.push('paragraph_open', 'p', 1)
          pOpen.block = true
          pushInline(state, body)
          const pClose = state.push('paragraph_close', 'p', -1)
          pClose.block = true
        }
        pushDetailsClose(state)
        state.line = startLine + 1
        return true
      }

      const afterOpen = state.src.slice(tag.end, max).trim()
      let summary: string | null = null
      if (afterOpen) {
        const split = splitLeadingSummary(afterOpen)
        if (!split || split.rest) return false
        summary = split.summary
      }

      const closeLine = findContainerClose(state, startLine, endLine)
      if (closeLine === -1) return false
      if (silent) return true

      let bodyStartLine = startLine + 1
      if (summary === null) {
        let probe = bodyStartLine
        while (probe < closeLine && state.isEmpty(probe)) probe++
        if (probe < closeLine) {
          const line = state.src.slice(lineTextStart(state, probe), lineTextEnd(state, probe))
          const split = splitLeadingSummary(line)
          if (split && !split.rest) {
            summary = split.summary
            bodyStartLine = probe + 1
          }
        }
      }

      pushDetailsOpen(state, summary ?? '', startLine, closeLine + 1)
      tokenizeContainerBody(state, bodyStartLine, closeLine)
      pushDetailsClose(state)
      state.line = closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.block.ruler.before(
    'html_block',
    'zfolio_safe_html_block',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      const pos = lineTextStart(state, startLine)
      const max = lineTextEnd(state, startLine)
      const tag = matchHtmlTag(state.src, pos, max)
      if (!tag || tag.closing) return false

      if (tag.name === 'hr') {
        if (tag.end !== max) return false
        const hrAttrs = sanitizeTagAttributes('hr', tag.attrs)
        if (hrAttrs === null) return false
        if (silent) return true
        const tok = state.push('zf_safe_html_block_raw', '', 0)
        tok.block = true
        tok.content = `<hr${hrAttrs}>\n`
        state.line = startLine + 1
        return true
      }

      if (!SAFE_BLOCK_TAGS.has(tag.name) || tag.selfClosing) return false
      const attrs = sanitizeTagAttributes(tag.name, tag.attrs)
      if (attrs === null) return false

      const sameLineClose = trailingCloseTagStart(state.src, tag.end, max, tag.name)
      const sameLinePieces =
        tag.end < max ? parseSameLineBlocks(state.src.slice(pos, max)) : null
      if (sameLinePieces || sameLineClose !== -1) {
        if (silent) return true
        if (sameLinePieces) {
          for (const piece of sameLinePieces) {
            if (piece.type === 'open') pushBlockOpen(state, piece)
            else if (piece.type === 'close') pushBlockClose(state, piece.open)
            else pushInline(state, piece.content)
          }
        } else {
          const piece = newBlockPiece(tag.name, attrs)
          const text = state.src.slice(tag.end, sameLineClose).trim()
          piece.hasText = text.length > 0
          pushBlockOpen(state, piece)
          if (text) pushInline(state, text)
          pushBlockClose(state, piece)
        }
        state.line = startLine + 1
        return true
      }

      if (tag.end < max) return false

      const closeLine = findContainerClose(state, startLine, endLine)
      if (closeLine === -1) return false
      if (silent) return true

      const piece = newBlockPiece(tag.name, attrs)
      piece.hasBlocks = true
      pushBlockOpen(state, piece)
      tokenizeContainerBody(state, startLine + 1, closeLine)
      pushBlockClose(state, piece)
      state.line = closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('html_inline', 'zfolio_safe_inline_html', (state, silent) => {
    const tag = matchHtmlTag(state.src, state.pos, state.posMax)
    if (!tag) return false

    if (VOID_INLINE_TAGS.has(tag.name) && !tag.closing && !tag.attrs) {
      if (!silent) {
        const token = state.push('zf_safe_html', '', 0)
        token.content = `<${tag.name}>`
      }
      state.pos = tag.end
      return true
    }

    if (GAUGE_TAGS.has(tag.name)) {
      // 必须连同闭合标签一起处理：未闭合的 <progress> 会把后面的正文当成不显示的后备内容吞掉。
      if (tag.closing) return false
      const gaugeAttrs = sanitizeGaugeAttributes(tag.attrs)
      const closer = tag.selfClosing ? null : findGaugeCloser(state, tag.end)
      if (gaugeAttrs === null || (!tag.selfClosing && closer?.name !== tag.name)) return false
      if (!silent) {
        const fallback = closer ? escapeHtml(state.src.slice(tag.end, closer.start)) : ''
        const token = state.push('zf_safe_html', '', 0)
        token.content = `<${tag.name}${gaugeAttrs}>${fallback}</${tag.name}>`
      }
      state.pos = closer ? closer.end : tag.end
      return true
    }

    if (!SAFE_INLINE_TAGS.has(tag.name)) return false
    if (tag.closing && (tag.attrs || tag.selfClosing)) return false

    const safeAttrs = tag.closing ? '' : sanitizeTagAttributes(tag.name, tag.attrs)
    if (safeAttrs === null) return false
    if (!silent) {
      const outputTag = tag.name === 'font' ? 'span' : tag.name
      const token = state.push('zf_safe_html', '', 0)
      token.content = tag.closing ? `</${outputTag}>` : `<${outputTag}${safeAttrs}>`
    }
    state.pos = tag.end
    return true
  })

  md.renderer.rules.zf_safe_html = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_html_block_raw = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_block_open = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_block_close = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_details_open = () => '<details open class="zf-details">\n'
  md.renderer.rules.zf_details_close = () => '</details>\n'
  md.renderer.rules.zf_summary_open = () => '<summary class="zf-details-summary">'
  md.renderer.rules.zf_summary_close = () => '</summary>\n'
  md.renderer.rules.zf_details_body_open = () => '<div class="zf-details-body">\n'
  md.renderer.rules.zf_details_body_close = () => '</div>\n'
}
