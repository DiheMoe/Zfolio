import type MarkdownIt from 'markdown-it'
import { escapeHtml } from '../domain/html-escape.js'
import type { RenderEnv } from './parser.js'
import { MAX_SVG_BYTES } from './svg/allowlist.js'
import { sanitizeSvg } from './svg/sanitizer.js'
import { findSvgEnd } from './svg/scanner.js'

export { extractStandaloneSvg } from './svg/scanner.js'
export { sanitizeSvg, type SanitizeSvgOptions } from './svg/sanitizer.js'

export function inlineSvgPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'html_block',
    'zfolio_svg_block',
    (state, startLine, endLine, silent) => {
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!
      const max = state.eMarks[startLine]!

      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      if (state.src.charCodeAt(pos) !== 0x3c) return false

      const firstLine = state.src.slice(pos, max)
      if (!/^<svg(?=[\s/>])/i.test(firstLine)) return false

      let chunk = ''
      let nextLine = startLine
      let foundEnd = -1
      let sawCloseSvg = false

      while (nextLine < endLine) {
        const lineStart = state.bMarks[nextLine]! + (nextLine === startLine ? state.tShift[nextLine]! : 0)
        const lineEnd = state.eMarks[nextLine]!
        const lineText = state.src.slice(lineStart, lineEnd)
        chunk += (nextLine === startLine ? '' : '\n') + lineText
        nextLine++
        if (chunk.length > MAX_SVG_BYTES) return false

        if (!sawCloseSvg && /<\/svg/i.test(lineText)) {
          sawCloseSvg = true
        }
        if ((sawCloseSvg && lineText.includes('>')) || (nextLine === startLine + 1 && lineText.includes('/>'))) {
          foundEnd = findSvgEnd(chunk, 0, chunk.length)
          if (foundEnd !== -1) break
        }
      }

      if (foundEnd === -1) return false
      const trailing = chunk.slice(foundEnd).trim()
      if (trailing.length > 0) return false

      if (silent) return true

      const token = state.push('zf_svg_block', 'figure', 0)
      token.map = [startLine, nextLine]
      token.content = chunk.slice(0, foundEnd)
      state.line = nextLine
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('html_inline', 'zfolio_svg_inline', (state, silent) => {
    const start = state.pos
    const max = state.posMax
    if (state.src.charCodeAt(start) !== 0x3c) return false
    if (!/^<svg(?=[\s/>])/i.test(state.src.slice(start, Math.min(max, start + 6)))) {
      return false
    }

    const end = findSvgEnd(state.src, start, max)
    if (end === -1) return false

    if (!silent) {
      const token = state.push('zf_svg_inline', 'span', 0)
      token.content = state.src.slice(start, end)
    }

    state.pos = end
    return true
  })

  md.renderer.rules.zf_svg_block = (tokens, idx, _options, env) => {
    const raw = tokens[idx]?.content ?? ''
    const renderEnv = env as RenderEnv | undefined
    const seq = renderEnv ? renderEnv.svgCount++ : 0
    const sanitized = sanitizeSvg(raw, {
      idPrefix: `zf-svg-${seq}-`,
      assetKeys: renderEnv?.assetKeys,
      inlineAssetPrefix: renderEnv?.inlineAssetPrefix,
    })
    if (!sanitized) {
      return `<p>${escapeHtml(raw)}</p>\n`
    }
    return `<figure class="zf-svg">${sanitized}</figure>\n`
  }

  md.renderer.rules.zf_svg_inline = (tokens, idx, _options, env) => {
    const raw = tokens[idx]?.content ?? ''
    const renderEnv = env as RenderEnv | undefined
    const seq = renderEnv ? renderEnv.svgCount++ : 0
    const sanitized = sanitizeSvg(raw, {
      idPrefix: `zf-svg-${seq}-`,
      assetKeys: renderEnv?.assetKeys,
      inlineAssetPrefix: renderEnv?.inlineAssetPrefix,
    })
    if (!sanitized) {
      return escapeHtml(raw)
    }
    return `<span class="zf-svg-inline">${sanitized}</span>`
  }
}
