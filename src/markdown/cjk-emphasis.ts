import type MarkdownIt from 'markdown-it'

const CJK_PUNCT_RE = /[「」『』（）【】《》“”‘’〈〉〔〕、，。！？：；]/

interface CjkDelimiterSpec {
  char: string
  len: 1 | 2
  openType: string
  closeType: string
  tag: string
  markup: string
}

const CJK_DELIMITERS: readonly CjkDelimiterSpec[] = [
  { char: '*', len: 2, openType: 'strong_open', closeType: 'strong_close', tag: 'strong', markup: '**' },
  { char: '*', len: 1, openType: 'em_open', closeType: 'em_close', tag: 'em', markup: '*' },
  { char: '~', len: 2, openType: 's_open', closeType: 's_close', tag: 's', markup: '~~' },
  { char: '=', len: 2, openType: 'mark_open', closeType: 'mark_close', tag: 'mark', markup: '==' },
]

function findClosingDelimiter(
  src: string,
  from: number,
  max: number,
  char: string,
  len: 1 | 2,
): number {
  let i = from
  let inCode = false
  let inMath = false

  while (i < max) {
    const ch = src[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      i++
      continue
    }
    if (!inCode && ch === '$') {
      inMath = !inMath
      i++
      continue
    }
    if (!inCode && !inMath && ch === char) {
      let runEnd = i + 1
      while (runEnd < max && src[runEnd] === char) runEnd++
      const runLen = runEnd - i
      if (runLen === len) {
        return i
      }
      i = runEnd
      continue
    }
    i++
  }
  return -1
}

// CommonMark / markdown-it 在强调、删除线、高亮分隔符紧贴中文标点且外侧连汉字时可能错位闭合，这里统一补齐。
export function cjkStrongPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('strikethrough', 'zfolio_cjk_strong', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    const src = state.src

    const firstCh = src[start]
    if (firstCh !== '*' && firstCh !== '~' && firstCh !== '=') return false
    if (start > 0 && src[start - 1] === firstCh) return false

    let runEnd = start + 1
    while (runEnd < max && src[runEnd] === firstCh) runEnd++
    const runLen = runEnd - start

    const spec = CJK_DELIMITERS.find((d) => d.char === firstCh && d.len === runLen)
    if (!spec) return false

    const innerStart = start + spec.len
    if (innerStart + spec.len >= max) return false

    const firstInner = src[innerStart]!
    if (firstInner === ' ' || firstInner === '\t') return false

    const close = findClosingDelimiter(src, innerStart, max, spec.char, spec.len)
    if (close === -1 || close === innerStart) return false

    const lastInner = src[close - 1]!
    if (lastInner === ' ' || lastInner === '\t') return false

    if (!CJK_PUNCT_RE.test(firstInner) && !CJK_PUNCT_RE.test(lastInner)) {
      return false
    }

    if (silent) {
      state.pos = close + spec.len
      return true
    }

    const openToken = state.push(spec.openType, spec.tag, 1)
    openToken.markup = spec.markup

    const savedPosMax = state.posMax
    state.pos = innerStart
    state.posMax = close
    state.md.inline.tokenize(state)
    state.posMax = savedPosMax

    const closeToken = state.push(spec.closeType, spec.tag, -1)
    closeToken.markup = spec.markup

    state.pos = close + spec.len
    return true
  })
}
