import type MarkdownIt from 'markdown-it'

const VOID_INLINE_RE = /^<(br|wbr)\s*\/?>/i
const HR_BLOCK_RE = /^<hr(?:\s+([^<>]*?))?\s*\/?>$/i

const SAFE_INLINE_TAGS = new Set([
  'span',
  'kbd',
  'sup',
  'sub',
  'mark',
  'del',
  's',
  'u',
  'ins',
  'b',
  'i',
  'strong',
  'em',
  'small',
  'abbr',
  'code',
  'font',
  'q',
  'cite',
  'var',
  'samp',
  'time',
  'ruby',
  'rt',
  'rp',
])

const SAFE_BLOCK_TAGS = new Set([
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

const SAFE_CSS_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'opacity',
  'font-size',
  'font-weight',
  'font-style',
  'font-family',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-decoration-color',
  'text-decoration-style',
  'text-underline-offset',
  'text-transform',
  'text-indent',
  'white-space',
  'word-break',
  'overflow-wrap',
  'vertical-align',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-width',
  'border-style',
  'border-radius',
  'box-shadow',
  'width',
  'max-width',
  'min-width',
  'height',
  'max-height',
  'min-height',
  'box-sizing',
  'overflow',
  'display',
  'gap',
  'row-gap',
  'column-gap',
  'align-items',
  'justify-content',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'flex-direction',
  'flex-wrap',
  'grid-template-columns',
  'grid-column',
  'grid-row',
])

const SAFE_DISPLAY_VALUES = new Set([
  'inline',
  'inline-block',
  'block',
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'none',
])

const SAFE_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify'])
const UNSAFE_CSS_VALUE_RE = /(?:url\s*\(|expression\s*\(|@import|javascript:|vbscript:|data:|behavior|-moz-binding|\\|[<>{};])/i
const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i

const INLINE_TAG_RE = /^<(\/?)([a-z][a-z0-9]*)(?:\s+([^<>]*?))?\s*(\/?)>/i
const BLOCK_OPEN_RE = /^<([a-z][a-z0-9]*)(?:\s+([^<>]*?))?\s*>/i
const DETAILS_OPEN_RE = /^<details(?:\s+([^<>]*?))?\s*>/i
const DETAILS_SINGLE_LINE_RE = /^<details(?:\s+[^<>]*?)?\s*>(?:<summary\s*>([\s\S]*?)<\/summary\s*>)?([\s\S]*?)<\/details\s*>$/i
const SUMMARY_LINE_RE = /^<summary\s*>([\s\S]*?)<\/summary\s*>$/i

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function sanitizeSafeCssStyle(raw: string): string {
  const safeParts: string[] = []
  for (const decl of raw.split(';')) {
    const colon = decl.indexOf(':')
    if (colon === -1) continue
    const prop = decl.slice(0, colon).trim().toLowerCase()
    const val = decl.slice(colon + 1).trim()
    if (!prop || !val) continue
    if (!SAFE_CSS_PROPERTIES.has(prop)) continue
    if (UNSAFE_CSS_VALUE_RE.test(val)) continue
    if (prop === 'display' && !SAFE_DISPLAY_VALUES.has(val.toLowerCase())) continue
    safeParts.push(`${prop}: ${val}`)
  }
  return safeParts.join('; ')
}

function sanitizeTagAttributes(tag: string, rawAttrs: string | undefined): string | null {
  if (!rawAttrs || !rawAttrs.trim()) return ''

  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let styleStr = ''
  let extraStyle = ''
  let titleVal = ''
  let alignVal = ''

  let match: RegExpExecArray | null
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1]!.toLowerCase()
    if (name.startsWith('on')) return null
    const val = (match[2] ?? match[3] ?? match[4] ?? '').trim()

    if (name === 'style') {
      styleStr = sanitizeSafeCssStyle(val)
    } else if (name === 'title' && val.length > 0 && val.length <= 200) {
      titleVal = val
    } else if (name === 'align' && SAFE_ALIGN_VALUES.has(val.toLowerCase())) {
      alignVal = val.toLowerCase()
    } else if (tag === 'font' && name === 'color' && SAFE_COLOR_RE.test(val)) {
      extraStyle = extraStyle ? `${extraStyle}; color: ${val}` : `color: ${val}`
    }
  }

  if (alignVal) {
    extraStyle = extraStyle ? `${extraStyle}; text-align: ${alignVal}` : `text-align: ${alignVal}`
  }

  const combinedStyle = [extraStyle, styleStr].filter(Boolean).join('; ')
  let out = ''
  if (combinedStyle) out += ` style="${escapeAttr(combinedStyle)}"`
  if (titleVal) out += ` title="${escapeAttr(titleVal)}"`
  return out
}

function findClosingTagLine(
  state: Parameters<Parameters<MarkdownIt['block']['ruler']['before']>[2]>[0],
  tag: string,
  startLine: number,
  endLine: number,
): number {
  const openRe = new RegExp(`^<${tag}(?:\\s+[^<>]*?)?\\s*>`, 'i')
  const closeRe = new RegExp(`^<\\/${tag}\\s*>$`, 'i')
  let depth = 1
  for (let line = startLine + 1; line < endLine; line++) {
    const pos = state.bMarks[line]! + state.tShift[line]!
    const max = state.eMarks[line]!
    const trimmed = state.src.slice(pos, max).trim()
    if (openRe.test(trimmed) && !closeRe.test(trimmed) && !new RegExp(`<\\/${tag}\\s*>$`, 'i').test(trimmed)) {
      depth++
    } else if (closeRe.test(trimmed)) {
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

      const singleMatch = DETAILS_SINGLE_LINE_RE.exec(firstLine)
      if (singleMatch) {
        if (silent) return true
        const summaryText = singleMatch[1]?.trim() ?? ''
        const bodyText = singleMatch[2]?.trim() ?? ''

        const openTok = state.push('zf_details_open', 'details', 1)
        openTok.block = true
        openTok.map = [startLine, startLine + 1]

        if (summaryText) {
          const sumOpen = state.push('zf_summary_open', 'summary', 1)
          sumOpen.block = true
          const sumInline = state.push('inline', '', 0)
          sumInline.content = summaryText
          sumInline.children = []
          const sumClose = state.push('zf_summary_close', 'summary', -1)
          sumClose.block = true
        }

        const bodyOpen = state.push('zf_details_body_open', 'div', 1)
        bodyOpen.block = true
        if (bodyText) {
          const pOpen = state.push('paragraph_open', 'p', 1)
          pOpen.block = true
          const bodyInline = state.push('inline', '', 0)
          bodyInline.content = bodyText
          bodyInline.children = []
          const pClose = state.push('paragraph_close', 'p', -1)
          pClose.block = true
        }
        const bodyClose = state.push('zf_details_body_close', 'div', -1)
        bodyClose.block = true

        const closeTok = state.push('zf_details_close', 'details', -1)
        closeTok.block = true

        state.line = startLine + 1
        return true
      }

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

      const closeLine = findClosingTagLine(state, 'details', startLine, endLine)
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

  md.block.ruler.before(
    'html_block',
    'zfolio_safe_html_block',
    (state, startLine, endLine, silent) => {
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!
      const max = state.eMarks[startLine]!
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false

      const firstLine = state.src.slice(pos, max).trim()
      if (!firstLine.startsWith('<')) return false

      const hrMatch = HR_BLOCK_RE.exec(firstLine)
      if (hrMatch) {
        const safeHrAttrs = sanitizeTagAttributes('hr', hrMatch[1])
        if (safeHrAttrs === null) return false
        if (silent) return true
        const tok = state.push('zf_safe_html_block_raw', '', 0)
        tok.block = true
        tok.content = `<hr${safeHrAttrs}>\n`
        state.line = startLine + 1
        return true
      }

      const openMatch = BLOCK_OPEN_RE.exec(firstLine)
      if (!openMatch?.[1]) return false
      const tag = openMatch[1].toLowerCase()
      if (!SAFE_BLOCK_TAGS.has(tag)) return false

      const safeAttrs = sanitizeTagAttributes(tag, openMatch[2])
      if (safeAttrs === null) return false
      const outputTag = tag === 'center' ? 'div' : tag
      const centerStyle =
        tag === 'center' && !safeAttrs.includes('text-align')
          ? safeAttrs
            ? safeAttrs.replace('style="', 'style="text-align: center; ')
            : ' style="text-align: center"'
          : safeAttrs

      const afterOpen = firstLine.slice(openMatch[0].length)
      const closeTagRe = new RegExp(`<\\/${tag}\\s*>$`, 'i')
      if (closeTagRe.test(afterOpen)) {
        if (silent) return true
        const innerText = afterOpen.replace(closeTagRe, '').trim()
        const openTok = state.push('zf_safe_block_open', outputTag, 1)
        openTok.block = true
        openTok.content = `<${outputTag}${centerStyle}>`
        if (innerText) {
          const inlineTok = state.push('inline', '', 0)
          inlineTok.content = innerText
          inlineTok.children = []
        }
        const closeTok = state.push('zf_safe_block_close', outputTag, -1)
        closeTok.block = true
        closeTok.content = `</${outputTag}>\n`
        state.line = startLine + 1
        return true
      }

      if (afterOpen.trim().length > 0) return false

      const closeLine = findClosingTagLine(state, tag, startLine, endLine)
      if (closeLine === -1) return false

      if (silent) return true

      const openTok = state.push('zf_safe_block_open', outputTag, 1)
      openTok.block = true
      openTok.map = [startLine, closeLine + 1]
      openTok.content = `<${outputTag}${centerStyle}>\n`

      const oldParentType = state.parentType
      const oldLineMax = state.lineMax
      state.parentType = 'blockquote'
      state.lineMax = closeLine
      state.md.block.tokenize(state, startLine + 1, closeLine)
      state.parentType = oldParentType
      state.lineMax = oldLineMax

      const closeTok = state.push('zf_safe_block_close', outputTag, -1)
      closeTok.block = true
      closeTok.content = `</${outputTag}>\n`

      state.line = closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.inline.ruler.before('html_inline', 'zfolio_safe_inline_html', (state, silent) => {
    const start = state.pos
    if (state.src.charCodeAt(start) !== 0x3c) return false

    const slice = state.src.slice(start, state.posMax)
    const voidMatch = VOID_INLINE_RE.exec(slice)
    if (voidMatch?.[1]) {
      if (!silent) {
        const token = state.push('zf_safe_html', '', 0)
        token.content = `<${voidMatch[1].toLowerCase()}>`
      }
      state.pos = start + voidMatch[0].length
      return true
    }

    const tagMatch = INLINE_TAG_RE.exec(slice)
    if (tagMatch?.[2]) {
      const isClose = tagMatch[1] === '/'
      const tag = tagMatch[2].toLowerCase()
      const rawAttrs = tagMatch[3]
      const isSelfClose = tagMatch[4] === '/'

      if (!SAFE_INLINE_TAGS.has(tag)) return false
      if (isClose && (rawAttrs || isSelfClose)) return false

      const outputTag = tag === 'font' ? 'span' : tag
      let safeAttrs = ''
      if (!isClose) {
        const sanitized = sanitizeTagAttributes(tag, rawAttrs)
        if (sanitized === null) return false
        safeAttrs = sanitized
      }
      if (!silent) {
        const token = state.push('zf_safe_html', '', 0)
        token.content = isClose ? `</${outputTag}>` : `<${outputTag}${safeAttrs}>`
      }
      state.pos = start + tagMatch[0].length
      return true
    }

    return false
  })

  md.renderer.rules.zf_safe_html = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_html_block_raw = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_block_open = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_safe_block_close = (tokens, idx) => tokens[idx]?.content ?? ''
  md.renderer.rules.zf_details_open = () => '<details open class="zf-details">\n'
  md.renderer.rules.zf_details_close = () => '</details>\n'
  md.renderer.rules.zf_summary_open = () => '<summary class="zf-details-summary">'
  md.renderer.rules.zf_summary_close = () => '</summary>\n'
  md.renderer.rules.zf_details_body_open = () => '<div class="zf-details-body">\n'
  md.renderer.rules.zf_details_body_close = () => '</div>\n'
}
