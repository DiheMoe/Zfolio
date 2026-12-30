import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { lowerBound } from './lower-bound.js'

export function hasOddPrecedingBackslashes(src: string, pos: number): boolean {
  let count = 0
  let i = pos - 1
  while (i >= 0 && src.charCodeAt(i) === 0x5c) {
    count++
    i--
  }
  return count % 2 === 1
}

function findUnescapedDelimiter(src: string, from: number, max: number, closeChar: string): number {
  let pos = from
  while (pos < max) {
    const idx = src.indexOf(`\\${closeChar}`, pos)
    if (idx === -1 || idx + 2 > max) return -1
    if (!hasOddPrecedingBackslashes(src, idx)) {
      return idx
    }
    pos = idx + 2
  }
  return -1
}

type InlineCloser = ')' | ']'

// 每段行内文本只收集一次闭合符位置，避免每个未闭合的 \( 都重扫到文末。
const inlineClosers = new WeakMap<StateInline, Partial<Record<InlineCloser, number[]>>>()

function findInlineCloser(state: StateInline, from: number, closer: InlineCloser): number {
  let byCloser = inlineClosers.get(state)
  if (!byCloser) {
    byCloser = {}
    inlineClosers.set(state, byCloser)
  }
  let positions = byCloser[closer]
  if (!positions) {
    positions = []
    const { src } = state
    let idx = findUnescapedDelimiter(src, 0, src.length, closer)
    while (idx !== -1) {
      positions.push(idx)
      idx = findUnescapedDelimiter(src, idx + 2, src.length, closer)
    }
    byCloser[closer] = positions
  }
  const found = positions[lowerBound(positions.length, (i) => positions[i]!, from)]
  return found !== undefined && found + 2 <= state.posMax ? found : -1
}

interface LineText {
  end: number
  /** 该行首个与最后一个文字的下标；没有文字时 first 为 Infinity、last 为 -1。 */
  first: number
  last: number
}

const TEXT_CHAR_RE = /[\p{L}\p{N}\p{Extended_Pictographic}]/uy
const HTML_TAG_RE = /<[^<>\n]*>/y

// 每段行内文本只扫描一次，记下各行文字的起止位置。
const lineTexts = new WeakMap<StateInline, LineText[]>()

/** 逐行找出文字范围；HTML 标签、其他 \[…\] 公式和 Markdown 标记、标点都不算文字。 */
function collectLineTexts(state: StateInline): LineText[] {
  const { src } = state
  const lines: LineText[] = []
  for (let pos = 0; pos <= src.length; pos++) {
    const newline = src.indexOf('\n', pos)
    const line: LineText = { end: newline === -1 ? src.length : newline, first: Infinity, last: -1 }
    while (pos < line.end) {
      if (src[pos] === '\\') {
        const close = src[pos + 1] === '[' ? findInlineCloser(state, pos + 2, ']') : -1
        if (close !== -1 && close < line.end) pos = close + 2
        else pos += /[a-z]/i.test(src[pos + 1] ?? '') ? 1 : 2
        continue
      }
      HTML_TAG_RE.lastIndex = pos
      if (src[pos] === '<' && HTML_TAG_RE.test(src)) {
        pos = HTML_TAG_RE.lastIndex
        continue
      }
      TEXT_CHAR_RE.lastIndex = pos
      if (TEXT_CHAR_RE.test(src)) {
        line.first = Math.min(line.first, pos)
        line.last = pos
      }
      pos += src.codePointAt(pos)! > 0xffff ? 2 : 1
    }
    pos = line.end
    lines.push(line)
  }
  return lines
}

const MATH_SYNTAX_RE = /[\\^_=]/

/**
 * 同一行内 \[ 之前与 \] 之后都有文字，且括号里没有公式常用的 \ ^ _ =，
 * 说明是句中转义的方括号而不是公式。
 */
function isBracketInSentence(state: StateInline, open: number, close: number): boolean {
  if (MATH_SYNTAX_RE.test(state.src.slice(open + 2, close))) return false
  let lines = lineTexts.get(state)
  if (!lines) {
    lines = collectLineTexts(state)
    lineTexts.set(state, lines)
  }
  const line = lines[lowerBound(lines.length, (i) => lines[i]!.end, open)]
  return line !== undefined && close < line.end && line.first < open && line.last > close
}

interface BlockCloseScan {
  from: number
  /** 首个含 \] 的行，或中断公式块的行。 */
  stopLine: number
  /** stopLine 上闭合符在去缩进行文本中的下标；该行不能闭合公式块时为 -1。 */
  closeIdx: number
}

// 同一容器内，从任意一行出发到 stopLine 之前都没有 \]，因此其间所有 \[ 可共用同一次扫描结果。
const blockCloseScans = new WeakMap<StateBlock, Map<string, BlockCloseScan>>()

function scanBlockClose(state: StateBlock, from: number, endLine: number): BlockCloseScan {
  for (let line = from; line < endLine; line++) {
    const lineStart = state.bMarks[line]! + state.tShift[line]!
    const lineMax = state.eMarks[line]!
    if (lineStart < lineMax && state.tShift[line]! < state.blkIndent) {
      return { from, stopLine: line, closeIdx: -1 }
    }
    const lineText = state.src.slice(lineStart, lineMax)
    const closeIdx = findUnescapedDelimiter(lineText, 0, lineText.length, ']')
    if (closeIdx !== -1) {
      const closes = lineText.slice(closeIdx + 2).trim().length === 0
      return { from, stopLine: line, closeIdx: closes ? closeIdx : -1 }
    }
  }
  return { from, stopLine: endLine, closeIdx: -1 }
}

function findBlockClose(state: StateBlock, from: number, endLine: number): BlockCloseScan {
  let scans = blockCloseScans.get(state)
  if (!scans) {
    scans = new Map()
    blockCloseScans.set(state, scans)
  }
  const key = `${endLine}:${state.blkIndent}:${state.level}`
  let scan = scans.get(key)
  if (!scan || from < scan.from || from > scan.stopLine) {
    scan = scanBlockClose(state, from, endLine)
    scans.set(key, scan)
  }
  return scan
}

export function latexBracketMathPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'fence',
    'zfolio_math_block_bracket',
    (state, startLine, endLine, silent) => {
      const startPos = state.bMarks[startLine]! + state.tShift[startLine]!
      const maxPos = state.eMarks[startLine]!

      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      if (startPos + 2 > maxPos || state.src.slice(startPos, startPos + 2) !== '\\[') {
        return false
      }

      const firstLineRest = state.src.slice(startPos + 2, maxPos)
      const sameLineClose = findUnescapedDelimiter(firstLineRest, 0, firstLineRest.length, ']')
      if (sameLineClose !== -1) {
        const trailing = firstLineRest.slice(sameLineClose + 2).trim()
        if (trailing.length > 0) return false
        const content = firstLineRest.slice(0, sameLineClose).trim()
        if (!content) return false
        if (silent) return true

        const token = state.push('math_block', 'math', 0)
        token.block = true
        token.markup = '\\['
        token.content = content
        token.map = [startLine, startLine + 1]
        state.line = startLine + 1
        return true
      }

      const { stopLine: closingLine, closeIdx } = findBlockClose(state, startLine + 1, endLine)
      if (closeIdx === -1) return false
      if (silent) return true

      const closeLineStart = state.bMarks[closingLine]! + state.tShift[closingLine]!
      const lastLineBeforeClose = state.src.slice(closeLineStart, closeLineStart + closeIdx)
      const middle = state.getLines(startLine + 1, closingLine, state.tShift[startLine]!, true)
      const content = `${firstLineRest.trim() ? `${firstLineRest.trim()}\n` : ''}${middle}${lastLineBeforeClose.trim()}`.trim()
      if (!content) return false

      const token = state.push('math_block', 'math', 0)
      token.block = true
      token.markup = '\\['
      token.content = content
      token.map = [startLine, closingLine + 1]
      state.line = closingLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('escape', 'zfolio_math_inline_bracket', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    if (start + 4 > max) return false
    if (state.src.charCodeAt(start) !== 0x5c) return false

    // 先看下一个字符再回数反斜杠，否则一长串反斜杠会在每个位置都重数一遍。
    const opener = state.src[start + 1]
    if (opener !== '(' && opener !== '[') return false
    if (hasOddPrecedingBackslashes(state.src, start)) return false
    const closer = opener === '(' ? ')' : ']'

    const closeIdx = findInlineCloser(state, start + 2, closer)
    if (closeIdx === -1) return false

    const content = state.src.slice(start + 2, closeIdx).trim()
    if (!content) return false
    if (opener === '[' && isBracketInSentence(state, start, closeIdx)) return false

    if (!silent) {
      const token = state.push(opener === '(' ? 'math_inline' : 'math_block', 'math', 0)
      token.markup = `\\${opener}`
      token.content = content
    }

    state.pos = closeIdx + 2
    return true
  })
}
