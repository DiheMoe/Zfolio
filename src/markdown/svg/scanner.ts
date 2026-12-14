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

export function findSvgEnd(src: string, startPos: number, endPos: number): number {
  const firstOpen = readOpenTag(src, startPos, endPos)
  if (!firstOpen || firstOpen.name.toLowerCase() !== 'svg') return -1
  if (firstOpen.selfClosing) return firstOpen.endPos

  let depth = 1
  let pos = firstOpen.endPos

  while (pos < endPos) {
    const lt = src.indexOf('<', pos)
    if (lt === -1 || lt >= endPos) return -1

    if (src.startsWith('<!--', lt)) {
      const endComment = src.indexOf('-->', lt + 4)
      if (endComment === -1 || endComment + 3 > endPos) return -1
      pos = endComment + 3
      continue
    }

    if (src.startsWith('<![CDATA[', lt)) {
      const endCdata = src.indexOf(']]>', lt + 9)
      if (endCdata === -1 || endCdata + 3 > endPos) return -1
      pos = endCdata + 3
      continue
    }

    if (src.startsWith('</', lt)) {
      const gt = src.indexOf('>', lt + 2)
      if (gt === -1 || gt >= endPos) return -1
      if (src.slice(lt + 2, gt).trim().toLowerCase() === 'svg') {
        depth--
        pos = gt + 1
        if (depth === 0) return pos
        continue
      }
      pos = gt + 1
      continue
    }

    const nestedOpen = readOpenTag(src, lt, endPos)
    if (nestedOpen) {
      if (nestedOpen.name.toLowerCase() === 'svg' && !nestedOpen.selfClosing) {
        depth++
      }
      pos = nestedOpen.endPos
      continue
    }

    pos = lt + 1
  }

  return -1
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
  const end = findSvgEnd(raw, start, raw.length)
  if (end === -1) return null
  if (!isOnlyWhitespaceOrComments(raw, end, raw.length)) return null
  return raw.slice(start, end)
}
