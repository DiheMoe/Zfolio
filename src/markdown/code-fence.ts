import type { BundledLanguage, Highlighter } from 'shiki'
import { escapeHtml } from '../domain/html-escape.js'

export interface FenceMeta {
  lang: string
  title?: string
  highlightLines: Set<number>
  showLineNumbers: boolean
  startLine: number
}

const MAX_HIGHLIGHT_LINE = 10_000
const ANNOTATION_RE = /(?:(?:\/\/|#|;|--)\s*\[!code\s+(\+\+|--|highlight|hl)\]|\/\*\s*\[!code\s+(\+\+|--|highlight|hl)\]\s*\*\/)\s*$/

function parseLineRangeExpr(expr: string, out: Set<number>): void {
  for (const rawPart of expr.split(',')) {
    const part = rawPart.trim()
    const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(part)
    if (!match?.[1]) continue
    const start = Number.parseInt(match[1], 10)
    const end = match[2] ? Number.parseInt(match[2], 10) : start
    if (start < 1 || end < start || start > MAX_HIGHLIGHT_LINE) continue
    const capped = Math.min(end, start + 500, MAX_HIGHLIGHT_LINE)
    for (let n = start; n <= capped; n++) {
      out.add(n)
    }
  }
}

export function parseFenceMeta(rawInfo: string): FenceMeta {
  const info = rawInfo.trim()
  if (!info) {
    return { lang: '', highlightLines: new Set(), showLineNumbers: false, startLine: 1 }
  }

  const firstToken = info.split(/\s+/)[0] ?? ''
  let rest = info.slice(firstToken.length)
  let lang = firstToken.toLowerCase()
  let showLineNumbers = false
  let startLine = 1

  const colonIdx = lang.indexOf(':')
  if (colonIdx !== -1) {
    const suffix = lang.slice(colonIdx + 1)
    lang = lang.slice(0, colonIdx)
    const lnMatch = /^line-numbers(?:=(\d+))?$/.exec(suffix)
    if (lnMatch) {
      showLineNumbers = true
      if (lnMatch[1]) startLine = Math.max(1, Number.parseInt(lnMatch[1], 10))
    }
  }

  const braceInLang = /^([a-z0-9_+#.-]+)\{([^}]+)\}$/.exec(lang)
  const highlightLines = new Set<number>()
  if (braceInLang?.[1] && braceInLang[2]) {
    lang = braceInLang[1]
    parseLineRangeExpr(braceInLang[2], highlightLines)
  }

  for (const braceMatch of rest.matchAll(/\{([^}]+)\}/g)) {
    if (braceMatch[1]) {
      parseLineRangeExpr(braceMatch[1], highlightLines)
    }
  }

  let title: string | undefined
  const titleMatch = /title=(?:"([^"]+)"|'([^']+)'|([^\s]+))/.exec(rest)
  if (titleMatch) {
    title = (titleMatch[1] ?? titleMatch[2] ?? titleMatch[3])?.trim()
    rest = rest.replace(titleMatch[0], '')
  }

  const showLnMatch = /(?:^|\s)(?:showLineNumbers|lineNumbers|linenos)(?:=(\d+))?(?=\s|$)/i.exec(
    rest,
  )
  if (showLnMatch) {
    showLineNumbers = true
    if (showLnMatch[1]) startLine = Math.max(1, Number.parseInt(showLnMatch[1], 10))
  }

  return { lang, title, highlightLines, showLineNumbers, startLine }
}

interface ExtractedAnnotations {
  cleanedCode: string
  addedLines: Set<number>
  removedLines: Set<number>
  highlightedLines: Set<number>
}

function extractCodeAnnotations(
  rawCode: string,
  lang: string,
  baseHighlights: ReadonlySet<number>,
): ExtractedAnnotations {
  const trimmed = rawCode.endsWith('\n') ? rawCode.slice(0, -1) : rawCode
  const lines = trimmed.split('\n')
  const addedLines = new Set<number>()
  const removedLines = new Set<number>()
  const highlightedLines = new Set<number>(baseHighlights)

  const cleanedLines = lines.map((line, idx) => {
    const lineNum = idx + 1
    const match = ANNOTATION_RE.exec(line)
    if (match) {
      const kind = match[1] ?? match[2]
      if (kind === '++') addedLines.add(lineNum)
      else if (kind === '--') removedLines.add(lineNum)
      else highlightedLines.add(lineNum)
      return line.slice(0, match.index).replace(/[ \t]+$/, '')
    }
    if (lang === 'diff') {
      if (line.startsWith('+') && !line.startsWith('+++')) addedLines.add(lineNum)
      else if (line.startsWith('-') && !line.startsWith('---')) removedLines.add(lineNum)
    }
    return line
  })

  return {
    cleanedCode: cleanedLines.join('\n'),
    addedLines,
    removedLines,
    highlightedLines,
  }
}

export function renderMarkdownCodeBlock(
  hl: Highlighter,
  shikiTheme: string,
  rawCode: string,
  rawInfo: string,
): string {
  const meta = parseFenceMeta(rawInfo)
  const loaded = hl.getLoadedLanguages()
  const resolvedLang = meta.lang && loaded.includes(meta.lang) ? meta.lang : 'plaintext'
  const { cleanedCode, addedLines, removedLines, highlightedLines } = extractCodeAnnotations(
    rawCode,
    meta.lang,
    meta.highlightLines,
  )

  const rendered = hl.codeToHtml(cleanedCode, {
    lang: resolvedLang as BundledLanguage,
    theme: shikiTheme,
    transformers: [
      {
        name: 'zfolio:codeblock-meta',
        code(node) {
          this.addClassToHast(node, `language-${resolvedLang}`)
        },
        line(node, line) {
          if (meta.showLineNumbers) {
            node.properties['data-line'] = String(meta.startLine + line - 1)
          }
          if (addedLines.has(line)) {
            this.addClassToHast(node, 'zf-line-add')
          } else if (removedLines.has(line)) {
            this.addClassToHast(node, 'zf-line-del')
          } else if (highlightedLines.has(line)) {
            this.addClassToHast(node, 'zf-line-highlight')
          }
        },
      },
    ],
  })

  const label = meta.lang && meta.lang !== 'plaintext' && meta.lang !== 'text' ? meta.lang : ''
  const titleHtml = meta.title
    ? `<span class="zf-codeblock-title">${escapeHtml(meta.title)}</span>`
    : ''
  const langHtml = label ? `<span class="zf-codeblock-lang">${escapeHtml(label)}</span>` : ''
  const header = titleHtml || langHtml ? `<div class="zf-codeblock-bar">${titleHtml}${langHtml}</div>` : ''
  const extraClass = meta.showLineNumbers ? ' zf-codeblock--numbered' : ''
  return `<div class="zf-codeblock${extraClass}">${header}${rendered}</div>\n`
}
