import type MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { lowerBound } from './lower-bound.js'

const PLUS_CODE = 0x2b
const BACKTICK_CODE = 0x60
const BACKSLASH_CODE = 0x5c

interface PlusDelimiter {
  pos: number
  canClose: boolean
}

// 每段行内文本只扫描一次并记住所有 ++ 的位置，避免逐个开标记重扫剩余文本。
const delimiterCache = new WeakMap<StateInline, PlusDelimiter[]>()

function collectBacktickRuns(src: string): Map<number, number[]> {
  const startsByLength = new Map<number, number[]>()
  for (const match of src.matchAll(/`+/g)) {
    const len = match[0].length
    const starts = startsByLength.get(len)
    if (starts) starts.push(match.index)
    else startsByLength.set(len, [match.index])
  }
  return startsByLength
}

function scanPlusDelimiters(src: string): PlusDelimiter[] {
  const delimiters: PlusDelimiter[] = []
  const backtickRuns = collectBacktickRuns(src)
  const nextRunIndex = new Map<number, number>()

  let i = 0
  while (i < src.length) {
    const ch = src.charCodeAt(i)
    if (ch === BACKSLASH_CODE) {
      i += 2
      continue
    }
    if (ch !== BACKTICK_CODE && ch !== PLUS_CODE) {
      i++
      continue
    }

    let runEnd = i + 1
    while (runEnd < src.length && src.charCodeAt(runEnd) === ch) runEnd++
    const len = runEnd - i

    if (ch === BACKTICK_CODE) {
      const starts = backtickRuns.get(len) ?? []
      let next = nextRunIndex.get(len) ?? 0
      while (next < starts.length && starts[next]! < runEnd) next++
      nextRunIndex.set(len, next)
      i = next < starts.length ? starts[next]! + len : runEnd
      continue
    }

    if (len === 2) {
      delimiters.push({ pos: i, canClose: i > 0 && !/\s/.test(src[i - 1]!) })
    }
    i = runEnd
  }
  return delimiters
}

function getDelimiters(state: StateInline): PlusDelimiter[] {
  let delimiters = delimiterCache.get(state)
  if (!delimiters) {
    delimiters = scanPlusDelimiters(state.src)
    delimiterCache.set(state, delimiters)
  }
  return delimiters
}

function nextDelimiter(delimiters: PlusDelimiter[], from: number): PlusDelimiter | undefined {
  return delimiters[lowerBound(delimiters.length, (i) => delimiters[i]!.pos, from)]
}

/** 识别 `++i 和 i++`、`++i; j++` 这类自增写法，避免把两个运算符当成一对下划线标记。 */
function looksLikeIncrements(content: string): boolean {
  const first = /^[A-Za-z_$][\w$]*/.exec(content)?.[0]
  if (!first || first.length === content.length) return false
  let lastStart = content.length
  while (lastStart > 0 && /[\w$]/.test(content[lastStart - 1]!)) lastStart--
  const last = content.slice(lastStart)
  if (!/^[A-Za-z_$]/.test(last)) return false
  return first === last || (first.length === 1 && last.length === 1) || /[;{}=<>[\]]/.test(content)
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
    if (start > 0 && /[A-Za-z0-9+]/.test(state.src[start - 1]!)) return false
    if (/[\s+]/.test(state.src[start + 2]!)) return false

    // 紧邻的下一个 ++ 若不能闭合，说明它是新的开标记，当前这个按普通文本处理。
    const close = nextDelimiter(getDelimiters(state), start + 2)
    if (!close?.canClose || close.pos + 2 > max) return false
    if (looksLikeIncrements(state.src.slice(start + 2, close.pos))) return false

    if (silent) {
      state.pos = close.pos + 2
      return true
    }

    const openTok = state.push('ins_open', 'ins', 1)
    openTok.markup = '++'

    const oldMax = state.posMax
    state.pos = start + 2
    state.posMax = close.pos
    state.md.inline.tokenize(state)
    state.posMax = oldMax

    const closeTok = state.push('ins_close', 'ins', -1)
    closeTok.markup = '++'

    state.pos = close.pos + 2
    return true
  })
}
