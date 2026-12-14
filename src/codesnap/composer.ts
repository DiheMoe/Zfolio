import type { ThemedToken } from 'shiki'
import { escapeHtml } from '../domain/html-escape.js'
import type { TokenizedCode } from '../markdown/highlighter.js'
import { resolveBackdrop, type CodeSnapSpec, type WindowStyle } from './presets.js'

const DEFAULT_MONO_FONT =
  '"JetBrains Mono", "Fira Code", "LXGW WenKai Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", monospace'
const DEFAULT_UI_FONT =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'

function isDarkHex(hex: string): boolean {
  const cleaned = hex.replace('#', '')
  if (cleaned.length !== 6 && cleaned.length !== 3) return true
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned
  const r = Number.parseInt(full.slice(0, 2), 16)
  const g = Number.parseInt(full.slice(2, 4), 16)
  const b = Number.parseInt(full.slice(4, 6), 16)
  if ([r, g, b].some((n) => Number.isNaN(n))) return true
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b
  return luminance < 145
}

function renderTokensLine(tokens: ThemedToken[]): string {
  if (tokens.length === 0) return '&nbsp;'
  let out = ''
  for (const token of tokens) {
    const styles: string[] = []
    if (token.color) styles.push(`color:${token.color}`)
    if (token.fontStyle) {
      if (token.fontStyle & 1) styles.push('font-style:italic')
      if (token.fontStyle & 2) styles.push('font-weight:700')
      if (token.fontStyle & 4) styles.push('text-decoration:underline')
    }
    const content = escapeHtml(token.content)
    out += styles.length > 0 ? `<span style="${styles.join(';')}">${content}</span>` : content
  }
  return out
}

function buildTitleBar(
  windowStyle: WindowStyle,
  filename: string | undefined,
  lang: string,
): string {
  if (windowStyle === 'none') return ''

  const title = filename ? escapeHtml(filename) : ''
  const langBadge =
    lang && lang !== 'plaintext'
      ? `<span class="zs-lang">${escapeHtml(lang)}</span>`
      : '<span class="zs-lang-spacer"></span>'

  if (windowStyle === 'windows') {
    return (
      '<div class="zs-titlebar zs-titlebar--windows">' +
      `<div class="zs-win-title zs-win-title--left">${title || escapeHtml(lang)}</div>` +
      '<div class="zs-win-controls" aria-hidden="true">' +
      '<span class="zs-win-btn">&#8722;</span>' +
      '<span class="zs-win-btn">&#9633;</span>' +
      '<span class="zs-win-btn">&times;</span>' +
      '</div>' +
      '</div>'
    )
  }

  const dotsClass = windowStyle === 'macos-outline' ? 'zs-dots zs-dots--outline' : 'zs-dots'
  return (
    '<div class="zs-titlebar">' +
    `<div class="${dotsClass}" aria-hidden="true">` +
    '<span class="zs-dot zs-dot--red"></span>' +
    '<span class="zs-dot zs-dot--yellow"></span>' +
    '<span class="zs-dot zs-dot--green"></span>' +
    '</div>' +
    `<div class="zs-win-title">${title}</div>` +
    `<div class="zs-titlebar-right">${langBadge}</div>` +
    '</div>'
  )
}

export function composeCodeSnapHtml(
  spec: CodeSnapSpec,
  tokenized: TokenizedCode,
  locale: string,
  customFontsCss = '',
): { html: string; transparent: boolean } {
  const backdrop = resolveBackdrop(spec.backdrop)
  const dark = isDarkHex(tokenized.bg)
  const highlightSet = new Set(spec.highlightLines)
  const addedSet = new Set(spec.addedLines)
  const removedSet = new Set(spec.removedLines)
  const hasFocus = spec.dimUnhighlighted && highlightSet.size > 0
  const hasDiff = addedSet.size > 0 || removedSet.size > 0

  const lines = [...tokenized.lines]
  while (lines.length > 1 && lines[lines.length - 1]?.length === 0) {
    lines.pop()
  }

  const maxLineNo = spec.startLine + Math.max(0, lines.length - 1)
  const gutterDigits = Math.max(2, String(maxLineNo).length)

  const lineRows = lines
    .map((tokens, idx) => {
      const lineNo = spec.startLine + idx
      const isHighlight = highlightSet.has(lineNo)
      const isAdded = addedSet.has(lineNo)
      const isRemoved = removedSet.has(lineNo)
      const isDimmed = hasFocus && !isHighlight && !isAdded && !isRemoved

      const classes = ['zs-line']
      if (isHighlight) classes.push('zs-line--highlight')
      if (isAdded) classes.push('zs-line--added')
      if (isRemoved) classes.push('zs-line--removed')
      if (isDimmed) classes.push('zs-line--dimmed')

      const diffMark = hasDiff
        ? `<span class="zs-diff-sign">${isAdded ? '+' : isRemoved ? '−' : ''}</span>`
        : ''
      const lineNoCell = spec.lineNumbers
        ? `<span class="zs-lineno">${lineNo}</span>`
        : ''

      return (
        `<div class="${classes.join(' ')}">` +
        lineNoCell +
        diffMark +
        `<span class="zs-code-cell">${renderTokensLine(tokens)}</span>` +
        '</div>'
      )
    })
    .join('\n')

  const titleBar = buildTitleBar(spec.windowStyle, spec.filename, tokenized.resolvedLang)
  const watermarkHtml = spec.watermark
    ? `<div class="zs-watermark">${escapeHtml(spec.watermark)}</div>`
    : ''

  const borderColor = dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.10)'
  const headerBorder = dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.07)'
  const mutedFg = dark ? 'rgba(255, 255, 255, 0.42)' : 'rgba(15, 23, 42, 0.44)'
  const titleFg = dark ? 'rgba(255, 255, 255, 0.72)' : 'rgba(15, 23, 42, 0.70)'
  const highlightBg = dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(37, 99, 235, 0.09)'
  const highlightBar = dark ? '#38bdf8' : '#2563eb'
  const watermarkFg =
    backdrop.transparent || spec.backdrop === 'minimal'
      ? 'rgba(15, 23, 42, 0.50)'
      : 'rgba(255, 255, 255, 0.72)'
  const windowShadow = spec.shadow
    ? dark
      ? '0 26px 68px rgba(0, 0, 0, 0.55), 0 8px 24px rgba(0, 0, 0, 0.35)'
      : '0 24px 60px rgba(15, 23, 42, 0.22), 0 6px 18px rgba(15, 23, 42, 0.10)'
    : 'none'

  const widthRule = spec.width
    ? `width: ${spec.width}px;`
    : `width: fit-content; min-width: 440px; max-width: ${spec.maxWidth}px;`

  const gridCols = [
    spec.lineNumbers ? `${gutterDigits + 1.4}ch` : null,
    hasDiff ? '1.6ch' : null,
    'minmax(0, 1fr)',
  ]
    .filter(Boolean)
    .join(' ')

  const fontsBlock = customFontsCss ? `<style>${customFontsCss}</style>\n` : ''
  const html = `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta charset="utf-8">
<title>Zfolio CodeSnap</title>
${fontsBlock}<style>
head, title, meta, style { display: none; }
html, body, div, pre, section { display: block; }
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
#zf-root {
  display: inline-block;
  ${widthRule}
  padding: ${spec.paddingY}px ${spec.paddingX}px;
  background: ${backdrop.css};
  font-family: ${DEFAULT_UI_FONT};
}
.zs-window {
  width: 100%;
  background: ${tokenized.bg};
  color: ${tokenized.fg};
  border-radius: ${spec.borderRadius}px;
  border: 1px solid ${borderColor};
  box-shadow: ${windowShadow};
  overflow: hidden;
}
.zs-titlebar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid ${headerBorder};
  user-select: none;
}
.zs-titlebar--windows {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.zs-dots {
  display: flex;
  align-items: center;
  gap: 8px;
}
.zs-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  display: inline-block;
}
.zs-dot--red { background: #ff5f56; }
.zs-dot--yellow { background: #ffbd2e; }
.zs-dot--green { background: #27c93f; }
.zs-dots--outline .zs-dot {
  background: transparent;
  border: 1.5px solid ${mutedFg};
}
.zs-win-controls {
  display: flex;
  align-items: center;
  gap: 14px;
  color: ${mutedFg};
  font-size: 13px;
  line-height: 1;
}
.zs-win-title {
  font-size: 13px;
  font-weight: 500;
  color: ${titleFg};
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.zs-win-title--left { text-align: left; }
.zs-titlebar-right {
  display: flex;
  justify-content: flex-end;
}
.zs-lang {
  font-family: ${DEFAULT_MONO_FONT};
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: ${mutedFg};
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid ${headerBorder};
}
.zs-code-body {
  padding: 16px 0 18px;
  font-family: ${DEFAULT_MONO_FONT};
  font-size: ${spec.fontSize}px;
  line-height: ${spec.lineHeight};
}
.zs-line {
  display: grid;
  grid-template-columns: ${gridCols};
  align-items: baseline;
  padding: 0 22px 0 16px;
  border-left: 3px solid transparent;
}
.zs-line--highlight {
  background: ${highlightBg};
  border-left-color: ${highlightBar};
}
.zs-line--added {
  background: rgba(34, 197, 94, 0.16);
  border-left-color: #22c55e;
}
.zs-line--removed {
  background: rgba(239, 68, 68, 0.16);
  border-left-color: #ef4444;
}
.zs-line--dimmed {
  opacity: 0.42;
}
.zs-lineno {
  color: ${mutedFg};
  text-align: right;
  padding-right: 14px;
  user-select: none;
  font-variant-numeric: tabular-nums;
}
.zs-diff-sign {
  font-weight: 700;
  text-align: center;
  user-select: none;
}
.zs-line--added .zs-diff-sign { color: #22c55e; }
.zs-line--removed .zs-diff-sign { color: #ef4444; }
.zs-code-cell {
  white-space: ${spec.codeWrap ? 'pre-wrap' : 'pre'};
  overflow-wrap: ${spec.codeWrap ? 'anywhere' : 'normal'};
  word-break: ${spec.codeWrap ? 'break-word' : 'normal'};
  tab-size: 2;
}
.zs-watermark {
  margin-top: 12px;
  text-align: right;
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.03em;
  color: ${watermarkFg};
}
</style>
</head>
<body>
<div id="zf-root">
  <section class="zs-window">
    ${titleBar}
    <div class="zs-code-body">
${lineRows}
    </div>
  </section>
  ${watermarkHtml}
</div>
</body>
</html>`

  return { html, transparent: backdrop.transparent }
}
