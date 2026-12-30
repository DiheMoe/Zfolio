import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import { scopeIndent } from './container-scan.js'

const DEF_MARKER_RE = /^:[ \t]+(.*)$/

function inScope(state: StateBlock, line: number, indent: number): boolean {
  const offset = state.sCount[line]! - indent
  return offset >= 0 && offset < 4
}

function isDefLine(state: StateBlock, line: number, endLine: number, indent: number): boolean {
  if (line >= endLine || state.isEmpty(line) || !inScope(state, line, indent)) return false
  const pos = state.bMarks[line]! + state.tShift[line]!
  const max = state.eMarks[line]!
  return DEF_MARKER_RE.test(state.src.slice(pos, max))
}

export function deflistPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'paragraph',
    'zfolio_deflist',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      if (state.isEmpty(startLine)) return false
      const indent = scopeIndent(state, startLine)

      const termPos = state.bMarks[startLine]! + state.tShift[startLine]!
      const termMax = state.eMarks[startLine]!
      const firstText = state.src.slice(termPos, termMax).trim()
      if (!firstText || firstText.startsWith(':')) return false

      let defStart = startLine + 1
      if (defStart < endLine && state.isEmpty(defStart)) {
        defStart++
      }
      if (!isDefLine(state, defStart, endLine, indent)) return false

      if (silent) return true

      const dlOpen = state.push('dl_open', 'dl', 1)
      dlOpen.block = true
      dlOpen.map = [startLine, 0]

      let line = startLine
      while (line < endLine) {
        if (state.isEmpty(line)) {
          let probe = line + 1
          while (probe < endLine && state.isEmpty(probe)) probe++
          if (probe >= endLine || !inScope(state, probe, indent)) break
          const nextDef =
            probe + 1 < endLine && state.isEmpty(probe + 1) ? probe + 2 : probe + 1
          if (!isDefLine(state, nextDef, endLine, indent)) break
          line = probe
        } else if (!inScope(state, line, indent)) {
          break
        }

        const tPos = state.bMarks[line]! + state.tShift[line]!
        const tMax = state.eMarks[line]!
        const termContent = state.src.slice(tPos, tMax).trim()
        if (!termContent || termContent.startsWith(':')) break

        let dLine = line + 1
        if (dLine < endLine && state.isEmpty(dLine)) {
          dLine++
        }
        if (!isDefLine(state, dLine, endLine, indent)) break

        const dtOpen = state.push('dt_open', 'dt', 1)
        dtOpen.block = true
        dtOpen.map = [line, line + 1]
        const dtInline = state.push('inline', '', 0)
        dtInline.content = termContent
        dtInline.children = []
        const dtClose = state.push('dt_close', 'dt', -1)
        dtClose.block = true

        line = dLine
        while (line < endLine && isDefLine(state, line, endLine, indent)) {
          const dPos = state.bMarks[line]! + state.tShift[line]!
          const dMax = state.eMarks[line]!
          const match = DEF_MARKER_RE.exec(state.src.slice(dPos, dMax))
          const lines: string[] = [match?.[1] ?? '']
          const ddStartLine = line
          line++

          while (line < endLine) {
            if (state.isEmpty(line)) {
              const afterBlank = line + 1
              if (
                afterBlank < endLine &&
                state.sCount[afterBlank]! - indent >= 2 &&
                !isDefLine(state, afterBlank, endLine, indent)
              ) {
                lines.push('')
                line++
                continue
              }
              break
            }
            if (isDefLine(state, line, endLine, indent)) break
            if (state.sCount[line]! - indent < 2) break
            const contPos = state.bMarks[line]! + Math.min(state.tShift[line]!, indent + 2)
            lines.push(state.src.slice(contPos, state.eMarks[line]!))
            line++
          }

          const ddOpen = state.push('dd_open', 'dd', 1)
          ddOpen.block = true
          ddOpen.map = [ddStartLine, line]
          const ddInline = state.push('inline', '', 0)
          ddInline.content = lines.join('\n').trim()
          ddInline.children = []
          const ddClose = state.push('dd_close', 'dd', -1)
          ddClose.block = true

          if (line < endLine && state.isEmpty(line) && isDefLine(state, line + 1, endLine, indent)) {
            line++
          }
        }
      }

      dlOpen.map[1] = line
      const dlClose = state.push('dl_close', 'dl', -1)
      dlClose.block = true

      state.line = line
      return true
    },
    { alt: ['paragraph', 'reference'] },
  )
}
