import type MarkdownIt from 'markdown-it'

const PLUS_CODE = 0x2b

function findClosingPlus(src: string, from: number, max: number): number {
  for (let i = from; i + 1 < max; i++) {
    const ch = src.charCodeAt(i)
    if (ch === 0x5c) {
      i++
      continue
    }
    if (ch === 0x60) {
      let tickEnd = i + 1
      while (tickEnd < max && src.charCodeAt(tickEnd) === 0x60) tickEnd++
      const tickLen = tickEnd - i
      const closeTick = src.indexOf('`'.repeat(tickLen), tickEnd)
      if (closeTick !== -1 && closeTick < max) {
        i = closeTick + tickLen - 1
        continue
      }
    }
    if (ch === PLUS_CODE && src.charCodeAt(i + 1) === PLUS_CODE) {
      if (i + 2 < max && src.charCodeAt(i + 2) === PLUS_CODE) {
        continue
      }
      if (i > from && /\s/.test(src[i - 1]!)) continue
      return i
    }
  }
  return -1
}

export function insPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'zfolio_ins', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    if (start + 4 >= max) return false
    if (
      state.src.charCodeAt(start) !== PLUS_CODE ||
      state.src.charCodeAt(start + 1) !== PLUS_CODE
    ) {
      return false
    }
    if (start > 0 && /[A-Za-z0-9]/.test(state.src[start - 1]!)) return false
    if (state.src.charCodeAt(start + 2) === PLUS_CODE) return false
    if (/\s/.test(state.src[start + 2]!)) return false

    const close = findClosingPlus(state.src, start + 2, max)
    if (close === -1) return false

    if (silent) {
      state.pos = close + 2
      return true
    }

    const openTok = state.push('ins_open', 'ins', 1)
    openTok.markup = '++'

    const oldPos = state.pos
    const oldMax = state.posMax
    state.pos = start + 2
    state.posMax = close
    state.md.inline.tokenize(state)
    state.pos = oldPos
    state.posMax = oldMax

    const closeTok = state.push('ins_close', 'ins', -1)
    closeTok.markup = '++'

    state.pos = close + 2
    return true
  })
}
