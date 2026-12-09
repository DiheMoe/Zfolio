import type MarkdownIt from 'markdown-it'

const CJK_PUNCT_RE = /[「」『』（）【】《》“”‘’〈〉〔〕、，。！？：；]/

function findClosingDoubleStar(src: string, from: number, max: number): number {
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
    if (!inCode && !inMath && ch === '*' && src[i + 1] === '*') {
      if (src[i + 2] !== '*') {
        return i
      }
      i += 3
      continue
    }
    i++
  }
  return -1
}

// CommonMark 在 ** 紧贴中文标点且外侧直接连汉字时无法闭合加粗，这里补齐该高频场景。
export function cjkStrongPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'zfolio_cjk_strong', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    const src = state.src

    if (start + 4 > max) return false
    if (src[start] !== '*' || src[start + 1] !== '*') return false
    if (src[start + 2] === '*' || src[start + 2] === ' ' || src[start + 2] === '\t') return false
    if (start > 0 && src[start - 1] === '*') return false

    const close = findClosingDoubleStar(src, start + 2, max)
    if (close === -1 || close === start + 2) return false

    const firstInner = src[start + 2]!
    const lastInner = src[close - 1]!
    if (lastInner === ' ' || lastInner === '\t') return false

    if (!CJK_PUNCT_RE.test(firstInner) && !CJK_PUNCT_RE.test(lastInner)) {
      return false
    }

    if (silent) return true

    const openToken = state.push('strong_open', 'strong', 1)
    openToken.markup = '**'

    const savedPosMax = state.posMax
    state.pos = start + 2
    state.posMax = close
    state.md.inline.tokenize(state)
    state.posMax = savedPosMax

    const closeToken = state.push('strong_close', 'strong', -1)
    closeToken.markup = '**'

    state.pos = close + 2
    return true
  })
}
