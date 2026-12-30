import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { escapeHtml } from '../domain/html-escape.js'

type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

interface CalloutConfig {
  label: string
  iconSvg: string
}

const CALLOUTS: Record<CalloutKind, CalloutConfig> = {
  note: {
    label: '说明',
    iconSvg:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>',
  },
  tip: {
    label: '提示',
    iconSvg:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"/></svg>',
  },
  important: {
    label: '重点',
    iconSvg:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>',
  },
  warning: {
    label: '警告',
    iconSvg:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>',
  },
  caution: {
    label: '注意',
    iconSvg:
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/></svg>',
  },
}

const CALLOUT_ALIASES: Record<string, { kind: CalloutKind; label: string }> = {
  note: { kind: 'note', label: '说明' },
  info: { kind: 'note', label: '信息' },
  abstract: { kind: 'note', label: '摘要' },
  summary: { kind: 'note', label: '摘要' },
  tip: { kind: 'tip', label: '提示' },
  success: { kind: 'tip', label: '成功' },
  important: { kind: 'important', label: '重点' },
  warning: { kind: 'warning', label: '警告' },
  caution: { kind: 'caution', label: '注意' },
  danger: { kind: 'caution', label: '危险' },
  error: { kind: 'caution', label: '错误' },
}

const CALLOUT_HEADER_RE =
  /^\[!(NOTE|INFO|ABSTRACT|SUMMARY|TIP|SUCCESS|IMPORTANT|WARNING|CAUTION|DANGER|ERROR)\](?:[ \t]+([^\n]+))?(?:\n|$)/i

const ADMONITION_OPEN_RE =
  /^(:{3,})[ \t]*(note|info|abstract|summary|tip|success|important|warning|caution|danger|error|details)(?:[ \t]+([^\n]+))?[ \t]*$/i

function findClosingBlockquote(tokens: Token[], openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.type === 'blockquote_open') depth++
    else if (token.type === 'blockquote_close') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

export function calloutPlugin(md: MarkdownIt): void {
  md.block.ruler.before(
    'fence',
    'zfolio_admonition',
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!
      const max = state.eMarks[startLine]!
      if (state.src.charCodeAt(pos) !== 0x3a) return false

      const firstLine = state.src.slice(pos, max)
      const openMatch = ADMONITION_OPEN_RE.exec(firstLine)
      if (!openMatch?.[1] || !openMatch[2]) return false

      const fenceLen = openMatch[1].length
      const rawKind = openMatch[2].toLowerCase()
      const customTitle = openMatch[3]?.trim()

      let closeLine = -1
      let depth = 1
      for (let line = startLine + 1; line < endLine; line++) {
        if (state.sCount[line]! - state.blkIndent >= 4) continue
        const lPos = state.bMarks[line]! + state.tShift[line]!
        const lMax = state.eMarks[line]!
        const text = state.src.slice(lPos, lMax)
        if (ADMONITION_OPEN_RE.test(text)) {
          depth++
          continue
        }
        const closeMatch = /^(:{3,})[ \t]*$/.exec(text)
        if (closeMatch?.[1] && closeMatch[1].length >= fenceLen) {
          depth--
          if (depth === 0) {
            closeLine = line
            break
          }
        }
      }

      if (closeLine === -1) return false
      if (silent) return true

      const oldParentType = state.parentType
      const oldLineMax = state.lineMax
      state.parentType = 'blockquote'
      state.lineMax = closeLine

      if (rawKind === 'details') {
        const openTok = state.push('zf_details_open', 'details', 1)
        openTok.block = true
        openTok.map = [startLine, closeLine + 1]

        const sumOpen = state.push('zf_summary_open', 'summary', 1)
        sumOpen.block = true
        const sumInline = state.push('inline', '', 0)
        sumInline.content = customTitle || '详情'
        sumInline.children = []
        const sumClose = state.push('zf_summary_close', 'summary', -1)
        sumClose.block = true

        const bodyOpen = state.push('zf_details_body_open', 'div', 1)
        bodyOpen.block = true
        state.md.block.tokenize(state, startLine + 1, closeLine)
        const bodyClose = state.push('zf_details_body_close', 'div', -1)
        bodyClose.block = true

        const closeTok = state.push('zf_details_close', 'details', -1)
        closeTok.block = true
      } else {
        const resolved = CALLOUT_ALIASES[rawKind]!
        const config = CALLOUTS[resolved.kind]
        const openTok = state.push('zf_callout_open', 'aside', 1)
        openTok.block = true
        openTok.map = [startLine, closeLine + 1]
        openTok.meta = {
          kind: resolved.kind,
          title: customTitle || resolved.label,
          iconSvg: config.iconSvg,
        }

        state.md.block.tokenize(state, startLine + 1, closeLine)

        const closeTok = state.push('zf_callout_close', 'aside', -1)
        closeTok.block = true
      }

      state.parentType = oldParentType
      state.lineMax = oldLineMax
      state.line = closeLine + 1
      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  md.core.ruler.after('block', 'zfolio_callout', (state) => {
    const tokens = state.tokens
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i]
      if (open?.type !== 'blockquote_open') continue

      const pOpen = tokens[i + 1]
      const inline = tokens[i + 2]
      const pClose = tokens[i + 3]
      if (
        pOpen?.type !== 'paragraph_open' ||
        inline?.type !== 'inline' ||
        pClose?.type !== 'paragraph_close'
      ) {
        continue
      }

      const match = CALLOUT_HEADER_RE.exec(inline.content)
      if (!match?.[1]) continue

      const closeIdx = findClosingBlockquote(tokens, i)
      if (closeIdx === -1) continue

      const rawKind = match[1].toLowerCase()
      const resolved = CALLOUT_ALIASES[rawKind]!
      const kind = resolved.kind
      const config = CALLOUTS[kind]
      const title = match[2]?.trim() || resolved.label
      const remaining = inline.content.slice(match[0].length)

      open.type = 'zf_callout_open'
      open.tag = 'aside'
      open.meta = { kind, title, iconSvg: config.iconSvg }

      const close = tokens[closeIdx]
      if (close) {
        close.type = 'zf_callout_close'
        close.tag = 'aside'
      }

      if (remaining.trim().length === 0) {
        tokens.splice(i + 1, 3)
      } else {
        inline.content = remaining
      }
    }
  })

  md.renderer.rules.zf_callout_open = (tokens, idx) => {
    const meta = tokens[idx]?.meta as { kind: CalloutKind; title: string; iconSvg: string }
    return (
      `<aside class="zf-callout zf-callout--${meta.kind}">` +
      `<div class="zf-callout-title">${meta.iconSvg}<span>${escapeHtml(meta.title)}</span></div>` +
      `<div class="zf-callout-body">\n`
    )
  }

  md.renderer.rules.zf_callout_close = () => `</div></aside>\n`
}
