import type MarkdownIt from 'markdown-it'

const VOID_BR_RE = /^<br\s*\/?>/i
const SAFE_TAG_RE = /^<(\/?)(kbd|sup|sub|mark|del|s|u|ins|b|i|strong|em|small|abbr)\s*>/i
const DETAILS_OPEN_RE = /^<details(?:\s+open(?:\s*=\s*(?:"open"|'open'|open|""))?)?\s*>/i
const DETAILS_CLOSE_RE = /^<\/details\s*>$/i
const SUMMARY_LINE_RE = /^<summary\s*>([\s\S]*?)<\/summary\s*>$/i

function findClosingDetailsLine(
  state: Parameters<Parameters<MarkdownIt['block']['ruler']['before']>[2]>[0],
  startLine: number,
  endLine: number,
): number {
  let depth = 1
  for (let line = startLine + 1; line < endLine; line++) {
    const pos = state.bMarks[line]! + state.tShift[line]!
    const max = state.eMarks[line]!
    const trimmed = state.src.slice(pos, max).trim()
    if (DETAILS_OPEN_RE.test(trimmed)) {
      depth++
    } else if (DETAILS_CLOSE_RE.test(trimmed)) {
      depth--
      if (depth === 0) return line
    }
  }
  return -1
}

export function safeInlineHtmlPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'html_block',
    'zfolio_safe_details',
    (state, startLine, endLine, silent) => {
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!
      const max = state.eMarks[startLine]!
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false

      const firstLine = state.src.slice(pos, max).trim()
      const openMatch = DETAILS_OPEN_RE.exec(firstLine)
      if (!openMatch) return false

      const afterOpen = firstLine.slice(openMatch[0].length).trim()
      let summaryText: string | null = null
      let bodyStartLine = startLine + 1

      if (afterOpen.length > 0) {
        const inlineSummary = SUMMARY_LINE_RE.exec(afterOpen)
        if (!inlineSummary) return false
        summaryText = inlineSummary[1]!.trim()
      }

      const closeLine = findClosingDetailsLine(state, startLine, endLine)
      if (closeLine === -1) return false

      if (summaryText === null && bodyStartLine < closeLine) {
        let probe = bodyStartLine
        while (probe < closeLine && state.isEmpty(probe)) probe++
        if (probe < closeLine) {
          const pPos = state.bMarks[probe]! + state.tShift[probe]!
          const pMax = state.eMarks[probe]!
          const summaryMatch = SUMMARY_LINE_RE.exec(state.src.slice(pPos, pMax).trim())
          if (summaryMatch) {
            summaryText = summaryMatch[1]!.trim()
            bodyStartLine = probe + 1
          }
        }
      }

      if (silent) return true

      const openTok = state.push('zf_details_open', 'details', 1)
      openTok.block = true
      openTok.map = [startLine, closeLine + 1]

      if (summaryText) {
        const sumOpen = state.push('zf_summary_open', 'summary', 1)
        sumOpen.block = true
        const inlineTok = state.push('inline', '', 0)
        inlineTok.content = summaryText
        inlineTok.children = []
        const sumClose = state.push('zf_summary_close', 'summary', -1)
        sumClose.block = true
      }

      const bodyOpen = state.push('zf_details_body_open', 'div', 1)
      bodyOpen.block = true

      const oldParentType = state.parentType
      const oldLineMax = state.lineMax
      state.parentType = 'blockquote'
      state.lineMax = closeLine
      state.md.block.tokenize(state, bodyStartLine, closeLine)
      state.parentType = oldParentType
      state.lineMax = oldLineMax

      const bodyClose = state.push('zf_details_body_close', 'div', -1)
      bodyClose.block = true

      const closeTok = state.push('zf_details_close', 'details', -1)
      closeTok.block = true

      state.line = closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('html_inline', 'zfolio_safe_inline_html', (state, silent) => {
    const start = state.pos
    if (state.src.charCodeAt(start) !== 0x3c) return false

    const slice = state.src.slice(start, state.posMax)
    const brMatch = VOID_BR_RE.exec(slice)
    if (brMatch) {
      if (!silent) {
        const token = state.push('zf_safe_html', '', 0)
        token.content = '<br>'
      }
      state.pos = start + brMatch[0].length
      return true
    }

    const tagMatch = SAFE_TAG_RE.exec(slice)
    if (tagMatch?.[2]) {
      if (!silent) {
        const token = state.push('zf_safe_html', '', 0)
        token.content = `<${tagMatch[1] ?? ''}${tagMatch[2].toLowerCase()}>`
      }
      state.pos = start + tagMatch[0].length
      return true
    }

    return false
  })

  md.renderer.rules.zf_safe_html = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_details_open = () => '<details open class="zf-details">\n'
  md.renderer.rules.zf_details_close = () => '</details>\n'
  md.renderer.rules.zf_summary_open = () => '<summary class="zf-details-summary">'
  md.renderer.rules.zf_summary_close = () => '</summary>\n'
  md.renderer.rules.zf_details_body_open = () => '<div class="zf-details-body">\n'
  md.renderer.rules.zf_details_body_close = () => '</div>\n'
}
