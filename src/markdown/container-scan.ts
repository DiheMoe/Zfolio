import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import { matchHtmlTag, trailingCloseTagStart } from './html-tag.js'

export const SAFE_BLOCK_TAGS: ReadonlySet<string> = new Set([
  'div',
  'p',
  'center',
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'figure',
  'figcaption',
])

export const ADMONITION_OPEN_RE =
  /^(:{3,})[ \t]*(note|info|abstract|summary|tip|success|important|warning|caution|danger|error|details)(?:[ \t]+([^\n]+))?[ \t]*$/i
const ADMONITION_CLOSE_RE = /^(:{3,})[ \t]*$/

// 每个上下文只需扫描一遍；此上限仅用于兜底，保证任何构造的输入都不会退化为平方级扫描。
const MAX_SCAN_PASSES = 64

interface Opener {
  pos: number
  closeLine: number
}

interface ColonOpener extends Opener {
  len: number
}

type ScopeOpeners = Map<number, Opener>

interface ScanCache {
  scopes: Map<string, ScopeOpeners>
  remainingLines: number
}

interface OpenFence {
  char: number
  len: number
  indent: number
  line: number
}

const caches = new WeakMap<StateBlock, ScanCache>()

export function lineTextStart(state: StateBlock, line: number): number {
  return state.bMarks[line]! + state.tShift[line]!
}

export function lineTextEnd(state: StateBlock, line: number): number {
  const start = lineTextStart(state, line)
  let end = state.eMarks[line]!
  while (end > start && /\s/.test(state.src[end - 1]!)) end--
  return end
}

/**
 * 块规则既用于正式解析，也会被外层段落用来探测“惰性续行”能否打断段落。
 * 后一种情况下起始行缩进小于 blkIndent，此时应以该行自身缩进作为所属层级的基准。
 */
export function scopeIndent(state: StateBlock, startLine: number): number {
  return Math.min(state.blkIndent, state.sCount[startLine]!)
}

function isBlankFrom(src: string, from: number, max: number): boolean {
  for (let i = from; i < max; i++) {
    const ch = src.charCodeAt(i)
    if (ch !== 0x20 && ch !== 0x09) return false
  }
  return true
}

function closeColonContainer(
  stack: ColonOpener[],
  countByLen: Map<number, number>,
  len: number,
  line: number,
): void {
  // 优先闭合冒号数完全一致的最内层容器（其内部未闭合的容器视为普通文本），否则允许更长的闭合行收尾。
  const hasExact = (countByLen.get(len) ?? 0) > 0
  if (!hasExact && !(stack.length > 0 && stack[stack.length - 1]!.len < len)) return
  let opener: ColonOpener
  do {
    opener = stack.pop()!
    countByLen.set(opener.len, countByLen.get(opener.len)! - 1)
  } while (hasExact && opener.len !== len)
  opener.closeLine = line
}

function scanScope(
  state: StateBlock,
  startLine: number,
  endLine: number,
  indent: number,
  cache: ScanCache,
): ScopeOpeners {
  const { src } = state
  const openers: ScopeOpeners = new Map()
  const colonStack: ColonOpener[] = []
  const colonCountByLen = new Map<number, number>()
  const tagStacks = new Map<string, Opener[]>()
  let fence: OpenFence | null = null
  let fencesEnabled = true

  for (let line = startLine; ; line++) {
    const outside = line >= endLine || (!state.isEmpty(line) && state.sCount[line]! < indent)
    if (outside) {
      if (!fence) break
      // 围栏没有闭合：回到围栏之后重新扫描，不让它吞掉后面所有闭合标记。
      line = fence.line
      fence = null
      fencesEnabled = false
      continue
    }
    cache.remainingLines--
    if (state.isEmpty(line)) continue

    const pos = lineTextStart(state, line)
    const ch = src.charCodeAt(pos)

    if (ch === 0x60 || ch === 0x7e) {
      const max = state.eMarks[line]!
      let runEnd = pos + 1
      while (runEnd < max && src.charCodeAt(runEnd) === ch) runEnd++
      const len = runEnd - pos
      if (fence) {
        if (
          ch === fence.char &&
          len >= fence.len &&
          state.sCount[line]! < fence.indent + 4 &&
          isBlankFrom(src, runEnd, max)
        ) {
          fence = null
        }
      } else if (fencesEnabled && len >= 3) {
        const infoHasBacktick = ch === 0x60 && src.slice(runEnd, max).includes('`')
        if (!infoHasBacktick) fence = { char: ch, len, indent: state.sCount[line]!, line }
      }
      continue
    }
    if (fence) continue

    if (ch === 0x3a) {
      if (state.sCount[line]! - indent >= 4) continue
      const text = src.slice(pos, state.eMarks[line]!)
      const openLen = ADMONITION_OPEN_RE.exec(text)?.[1]?.length
      if (openLen) {
        const opener: ColonOpener = { pos, closeLine: -1, len: openLen }
        openers.set(line, opener)
        colonStack.push(opener)
        colonCountByLen.set(openLen, (colonCountByLen.get(openLen) ?? 0) + 1)
        continue
      }
      const closeLen = ADMONITION_CLOSE_RE.exec(text)?.[1]?.length
      if (closeLen) closeColonContainer(colonStack, colonCountByLen, closeLen, line)
      continue
    }

    if (ch === 0x3c) {
      const max = lineTextEnd(state, line)
      const tag = matchHtmlTag(src, pos, max)
      if (!tag || tag.selfClosing) continue
      if (tag.name !== 'details' && !SAFE_BLOCK_TAGS.has(tag.name)) continue
      if (tag.closing) {
        const opener = tag.end === max ? tagStacks.get(tag.name)?.pop() : undefined
        if (opener) opener.closeLine = line
      } else if (trailingCloseTagStart(src, tag.end, max, tag.name) === -1) {
        const opener: Opener = { pos, closeLine: -1 }
        openers.set(line, opener)
        const stack = tagStacks.get(tag.name)
        if (stack) stack.push(opener)
        else tagStacks.set(tag.name, [opener])
      }
    }
  }
  return openers
}

/**
 * 查找 startLine 处容器（::: 或块级 HTML 标签）的闭合行，未闭合返回 -1。
 * 一次扫描会记下同一上下文内所有容器的配对结果，后续查询直接命中，避免逐个开标签重扫到文末。
 */
export function findContainerClose(state: StateBlock, startLine: number, endLine: number): number {
  let cache = caches.get(state)
  if (!cache) {
    cache = { scopes: new Map(), remainingLines: state.bMarks.length * MAX_SCAN_PASSES }
    caches.set(state, cache)
  }

  const indent = scopeIndent(state, startLine)
  const key = `${endLine}:${indent}`
  let openers = cache.scopes.get(key)
  let opener = openers?.get(startLine)
  if (!openers || opener?.pos !== lineTextStart(state, startLine)) {
    if (cache.remainingLines <= 0) return -1
    openers = scanScope(state, startLine, endLine, indent, cache)
    cache.scopes.set(key, openers)
    opener = openers.get(startLine)
  }

  const closeLine = opener?.closeLine ?? -1
  if (closeLine === -1 || closeLine >= endLine) return -1
  // 容器内部会以 closeLine 为界继续解析，行内容不变，可直接复用本次结果。
  cache.scopes.set(`${closeLine}:${indent}`, openers)
  return closeLine
}
