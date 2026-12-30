import { MAX_SVG_BYTES } from './allowlist.js'

export interface ParsedOpenTag {
  name: string
  rawAttrs: string
  selfClosing: boolean
  endPos: number
}

export function readOpenTag(src: string, start: number, limit: number): ParsedOpenTag | null {
  if (src.charCodeAt(start) !== 0x3c) return null
  let pos = start + 1
  if (pos >= limit) return null

  const first = src.charCodeAt(pos)
  const isAlpha = (first >= 65 && first <= 90) || (first >= 97 && first <= 122)
  if (!isAlpha) return null

  const nameStart = pos
  pos++
  while (pos < limit) {
    const c = src.charCodeAt(pos)
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 95 ||
      c === 45 ||
      c === 58
    if (!ok) break
    pos++
  }
  const name = src.slice(nameStart, pos)

  if (pos < limit) {
    const ch = src.charCodeAt(pos)
    const isSpace = ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12
    if (!isSpace && ch !== 47 && ch !== 62) return null
  }

  const attrsStart = pos
  let quote = 0
  while (pos < limit) {
    const c = src.charCodeAt(pos)
    if (quote !== 0) {
      if (c === quote) quote = 0
      pos++
      continue
    }
    if (c === 34 || c === 39) {
      quote = c
      pos++
      continue
    }
    if (c === 60) return null
    if (c === 62) {
      let attrsEnd = pos
      let selfClosing = false
      let back = pos - 1
      while (back >= attrsStart) {
        const bc = src.charCodeAt(back)
        if (bc === 32 || bc === 9 || bc === 10 || bc === 13 || bc === 12) {
          back--
          continue
        }
        if (bc === 47) {
          selfClosing = true
          attrsEnd = back
        }
        break
      }
      return {
        name,
        rawAttrs: src.slice(attrsStart, attrsEnd),
        selfClosing,
        endPos: pos + 1,
      }
    }
    pos++
  }

  return null
}

// 正常文档几乎只会扫描一遍；此上限用于兜底，保证任何构造的输入都不会退化为平方级扫描。
const MAX_SCAN_PASSES = 64

/**
 * 在同一段文本上查询 <svg> 的结束位置。
 * 一次扫描会用栈记下途中所有 <svg> 的配对结果，之后查询其中任何一个都直接命中。
 */
export class SvgEndFinder {
  private readonly src: string
  private readonly endsByLimit = new Map<number, Map<number, number>>()
  private readonly nextIndex = new Map<string, { from: number; index: number }>()
  private remainingChars: number

  constructor(src: string) {
    this.src = src
    this.remainingChars = src.length * MAX_SCAN_PASSES
  }

  /** 返回 start 处 <svg> 对应闭合标签之后的下标；未闭合或超出 limit 时返回 -1。 */
  find(start: number, limit: number): number {
    let ends = this.endsByLimit.get(limit)
    if (!ends) {
      ends = new Map()
      this.endsByLimit.set(limit, ends)
    }
    const known = ends.get(start)
    if (known !== undefined) return known
    if (this.remainingChars <= 0) return -1
    const stoppedAt = this.scan(start, limit, ends)
    this.remainingChars -= stoppedAt - start
    const end = ends.get(start) ?? -1
    ends.set(start, end)
    return end
  }

  private indexOf(needle: string, from: number): number {
    const cached = this.nextIndex.get(needle)
    if (cached && from >= cached.from && from <= cached.index) return cached.index
    const found = this.src.indexOf(needle, from)
    const index = found === -1 ? Number.POSITIVE_INFINITY : found
    this.nextIndex.set(needle, { from, index })
    return index
  }

  private scan(start: number, limit: number, ends: Map<number, number>): number {
    const { src } = this
    const openStack: number[] = []
    let pos = start

    while (pos < limit) {
      const lt = this.indexOf('<', pos)
      if (lt >= limit) break

      if (src.startsWith('<!--', lt)) {
        pos = this.indexOf('-->', lt + 4) + 3
        continue
      }
      if (src.startsWith('<![CDATA[', lt)) {
        pos = this.indexOf(']]>', lt + 9) + 3
        continue
      }
      if (src.startsWith('</', lt)) {
        const gt = this.indexOf('>', lt + 2)
        if (gt >= limit) break
        pos = gt + 1
        if (src.slice(lt + 2, gt).trim().toLowerCase() === 'svg') {
          ends.set(openStack.pop()!, pos)
          if (openStack.length === 0) return pos
        }
        continue
      }

      const open = readOpenTag(src, lt, limit)
      pos = open ? open.endPos : lt + 1
      if (open?.name.toLowerCase() === 'svg') {
        if (open.selfClosing) ends.set(lt, pos)
        else openStack.push(lt)
      }
      if (openStack.length === 0) return pos
    }

    for (const unclosed of openStack) ends.set(unclosed, -1)
    return limit
  }
}

function skipSvgPreamble(src: string, start: number, limit: number): number {
  let pos = start
  while (pos < limit) {
    while (pos < limit && /\s/.test(src[pos]!)) pos++
    if (pos >= limit) break

    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4)
      if (end === -1 || end + 3 > limit) return -1
      pos = end + 3
      continue
    }

    if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2)
      if (end === -1 || end + 2 > limit) return -1
      pos = end + 2
      continue
    }

    if (/^<!doctype\b/i.test(src.slice(pos, Math.min(limit, pos + 10)))) {
      let i = pos + 9
      let bracketDepth = 0
      let quote = 0
      let closed = false
      while (i < limit) {
        const c = src.charCodeAt(i)
        if (quote !== 0) {
          if (c === quote) quote = 0
        } else if (c === 34 || c === 39) {
          quote = c
        } else if (c === 91) {
          bracketDepth++
        } else if (c === 93 && bracketDepth > 0) {
          bracketDepth--
        } else if (c === 62 && bracketDepth === 0) {
          pos = i + 1
          closed = true
          break
        }
        i++
      }
      if (!closed) return -1
      continue
    }

    break
  }
  return pos
}

function isOnlyWhitespaceOrComments(src: string, start: number, limit: number): boolean {
  let pos = start
  while (pos < limit) {
    while (pos < limit && /\s/.test(src[pos]!)) pos++
    if (pos >= limit) return true
    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4)
      if (end === -1 || end + 3 > limit) return false
      pos = end + 3
      continue
    }
    return false
  }
  return true
}

export function extractStandaloneSvg(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_SVG_BYTES) return null
  const start = skipSvgPreamble(raw, 0, raw.length)
  if (start === -1 || start >= raw.length) return null
  if (!/^<svg(?=[\s/>])/i.test(raw.slice(start, Math.min(raw.length, start + 6)))) {
    return null
  }
  const end = new SvgEndFinder(raw).find(start, raw.length)
  if (end === -1) return null
  if (!isOnlyWhitespaceOrComments(raw, end, raw.length)) return null
  return raw.slice(start, end)
}
