import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { escapeHtml } from '../domain/html-escape.js'
import { lowerBound } from './lower-bound.js'
import type { RenderEnv } from './parser.js'
import { MAX_SVG_BYTES } from './svg/allowlist.js'
import { sanitizeSvg } from './svg/sanitizer.js'
import { SvgEndFinder } from './svg/scanner.js'

export { extractStandaloneSvg } from './svg/scanner.js'
export { sanitizeSvg, type SanitizeSvgOptions } from './svg/sanitizer.js'

const FIRST_WINDOW_LINES = 16
const WINDOW_GROWTH = 4
const MAX_WINDOW_PASSES = 64

/** 一段连续行去掉引用前缀后的文本。 */
interface LineWindow {
  startLine: number
  lineMarks: number[]
  lineOffsets: number[]
  text: string
  finder: SvgEndFinder
}

interface SvgBlockCache {
  /** 以 endLine 为键，覆盖到容器末尾的窗口。 */
  scopes: Map<number, LineWindow>
  remainingChars: number
}

interface SvgBlockMatch {
  content: string
  nextLine: number
}

const blockCaches = new WeakMap<StateBlock, SvgBlockCache>()
const inlineFinders = new WeakMap<StateInline, SvgEndFinder>()

function buildWindow(state: StateBlock, startLine: number, endLine: number): LineWindow {
  const lines: string[] = []
  const lineMarks: number[] = []
  const lineOffsets: number[] = []
  let offset = 0
  for (let line = startLine; line < endLine; line++) {
    const mark = state.bMarks[line]!
    const text = state.src.slice(mark, state.eMarks[line]!)
    lines.push(text)
    lineMarks.push(mark)
    lineOffsets.push(offset)
    offset += text.length + 1
  }
  const text = lines.join('\n')
  return { startLine, lineMarks, lineOffsets, text, finder: new SvgEndFinder(text) }
}

function matchSvgBlock(state: StateBlock, line: number, window: LineWindow): SvgBlockMatch | null {
  const { startLine, lineOffsets, text, finder } = window
  const start = lineOffsets[line - startLine]! + state.tShift[line]!
  const end = finder.find(start, text.length)
  if (end === -1) return null

  const nextIndex = lowerBound(lineOffsets.length, (i) => lineOffsets[i]!, end)
  const closeLineEnd = nextIndex < lineOffsets.length ? lineOffsets[nextIndex]! - 1 : text.length
  if (closeLineEnd - start > MAX_SVG_BYTES) return null
  if (text.slice(end, closeLineEnd).trim().length > 0) return null

  const content = text.slice(start, end)
  const nextLine = startLine + nextIndex
  // 跨行书写的自闭合 <svg … /> 交给行内规则处理。
  if (nextLine > line + 1 && !/<\/svg/i.test(content)) return null
  return { content, nextLine }
}

function findSvgBlock(state: StateBlock, startLine: number, endLine: number): SvgBlockMatch | null {
  let cache = blockCaches.get(state)
  if (!cache) {
    cache = { scopes: new Map(), remainingChars: state.src.length * MAX_WINDOW_PASSES }
    blockCaches.set(state, cache)
  }

  // 引用块与脚注会临时改写 bMarks，行首位置不一致说明缓存来自另一层容器。
  const scope = cache.scopes.get(endLine)
  if (scope && scope.lineMarks[startLine - scope.startLine] === state.bMarks[startLine]) {
    return matchSvgBlock(state, startLine, scope)
  }

  // 从小窗口开始成倍扩大：能成块的 SVG 只付出与自身大小相当的代价，否则扩到容器末尾并缓存供后续复用。
  for (let span = FIRST_WINDOW_LINES; cache.remainingChars > 0; span *= WINDOW_GROWTH) {
    const windowEnd = Math.min(endLine, startLine + span)
    const window = buildWindow(state, startLine, windowEnd)
    cache.remainingChars -= window.text.length
    if (windowEnd === endLine) cache.scopes.set(endLine, window)
    const match = matchSvgBlock(state, startLine, window)
    if (match || windowEnd === endLine) return match
  }
  return null
}

function findInlineSvgEnd(state: StateInline, start: number): number {
  let finder = inlineFinders.get(state)
  if (!finder) {
    finder = new SvgEndFinder(state.src)
    inlineFinders.set(state, finder)
  }
  return finder.find(start, state.posMax)
}

export function inlineSvgPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'html_block',
    'zfolio_svg_block',
    (state, startLine, endLine, silent) => {
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!
      const max = state.eMarks[startLine]!

      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      if (state.src.charCodeAt(pos) !== 0x3c) return false

      if (!/^<svg(?=[\s/>])/i.test(state.src.slice(pos, Math.min(max, pos + 6)))) return false

      const match = findSvgBlock(state, startLine, endLine)
      if (!match) return false

      if (silent) return true

      const token = state.push('zf_svg_block', 'figure', 0)
      token.map = [startLine, match.nextLine]
      token.content = match.content
      state.line = match.nextLine
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('html_inline', 'zfolio_svg_inline', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    if (state.src.charCodeAt(start) !== 0x3c) return false
    if (!/^<svg(?=[\s/>])/i.test(state.src.slice(start, Math.min(max, start + 6)))) {
      return false
    }

    const end = findInlineSvgEnd(state, start)
    if (end === -1) return false

    if (!silent) {
      const token = state.push('zf_svg_inline', 'span', 0)
      token.content = state.src.slice(start, end)
    }

    state.pos = end
    return true
  })

  md.renderer.rules.zf_svg_block = (tokens, idx, _options, env) => {
    const raw = tokens[idx]?.content ?? ''
    const renderEnv = env as RenderEnv | undefined
    const seq = renderEnv ? renderEnv.svgCount++ : 0
    const sanitized = sanitizeSvg(raw, {
      idPrefix: `zf-svg-${seq}-`,
      assetKeys: renderEnv?.assetKeys,
      inlineAssetPrefix: renderEnv?.inlineAssetPrefix,
    })
    if (!sanitized) {
      return `<p>${escapeHtml(raw)}</p>\n`
    }
    return `<figure class="zf-svg">${sanitized}</figure>\n`
  }

  md.renderer.rules.zf_svg_inline = (tokens, idx, _options, env) => {
    const raw = tokens[idx]?.content ?? ''
    const renderEnv = env as RenderEnv | undefined
    const seq = renderEnv ? renderEnv.svgCount++ : 0
    const sanitized = sanitizeSvg(raw, {
      idPrefix: `zf-svg-${seq}-`,
      assetKeys: renderEnv?.assetKeys,
      inlineAssetPrefix: renderEnv?.inlineAssetPrefix,
    })
    if (!sanitized) {
      return escapeHtml(raw)
    }
    return `<span class="zf-svg-inline">${sanitized}</span>`
  }
}
