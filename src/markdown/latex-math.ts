import type MarkdownIt from 'markdown-it'

function hasOddPrecedingBackslashes(src: string, pos: number): boolean {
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

      let nextLine = startLine + 1
      let closingLine = -1
      let lastLineBeforeClose = ''

      while (nextLine < endLine) {
        const lineStart = state.bMarks[nextLine]! + state.tShift[nextLine]!
        const lineMax = state.eMarks[nextLine]!
        if (lineStart < lineMax && state.tShift[nextLine]! < state.blkIndent) break

        const lineText = state.src.slice(lineStart, lineMax)
        const closeIdx = findUnescapedDelimiter(lineText, 0, lineText.length, ']')
        if (closeIdx !== -1) {
          if (lineText.slice(closeIdx + 2).trim().length === 0) {
            closingLine = nextLine
            lastLineBeforeClose = lineText.slice(0, closeIdx)
          }
          break
        }
        nextLine++
      }

      if (closingLine === -1) return false
      if (silent) return true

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
    if (hasOddPrecedingBackslashes(state.src, start)) return false

    const opener = state.src[start + 1]
    if (opener !== '(' && opener !== '[') return false
    const closer = opener === '(' ? ')' : ']'

    const closeIdx = findUnescapedDelimiter(state.src, start + 2, max, closer)
    if (closeIdx === -1) return false

    const content = state.src.slice(start + 2, closeIdx).trim()
    if (!content) return false

    if (!silent) {
      const token = state.push(opener === '(' ? 'math_inline' : 'math_block', 'math', 0)
      token.markup = `\\${opener}`
      token.content = content
    }

    state.pos = closeIdx + 2
    return true
  })
}
