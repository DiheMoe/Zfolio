import { CODE_COLOR_FIXES } from '../domain/palettes.js'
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
const MAX_HIGHLIGHT_RANGES = 200
// 仅含数字、逗号、连字符的花括号才是行号区间；排除内层 { 以保证线性匹配。
const LINE_RANGE_RE = /\{([\d\s,-]+)\}(:?)/g
const TITLE_RE = /title=(?:"([^"]+)"|'([^']+)'|([^\s]+))/
const LINE_NUMBERS_RE = /(?:^|\s)(?:showLineNumbers|lineNumbers|linenos)(?:=(\d+))?(?=\s|$)/i
const ANNOTATION_RE = /(?:(?:\/\/|#|;|--)\s*\[!code\s+(\+\+|--|highlight|hl)\]|\/\*\s*\[!code\s+(\+\+|--|highlight|hl)\]\s*\*\/)\s*$/

function parseLineRanges(exprs: readonly string[]): Set<number> {
  const out = new Set<number>()
  const parts = exprs.join(',').split(',', MAX_HIGHLIGHT_RANGES)
  for (const rawPart of parts) {
    const match = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(rawPart.trim())
    if (!match?.[1]) continue
    const start = Number.parseInt(match[1], 10)
    const end = match[2] ? Number.parseInt(match[2], 10) : start
    if (start < 1 || end < start || start > MAX_HIGHLIGHT_LINE) continue
    const capped = Math.min(end, start + 500, MAX_HIGHLIGHT_LINE)
    for (let n = start; n <= capped; n++) {
      out.add(n)
    }
  }
  return out
}

export function parseFenceMeta(rawInfo: string): FenceMeta {
  let info = rawInfo.trim()

  let title: string | undefined
  const titleMatch = TITLE_RE.exec(info)
  if (titleMatch) {
    title = (titleMatch[1] ?? titleMatch[2] ?? titleMatch[3])?.trim()
    info = `${info.slice(0, titleMatch.index)} ${info.slice(titleMatch.index + titleMatch[0].length)}`
  }

  const rangeExprs: string[] = []
  // `ts{1}:line-numbers` 去掉区间后须仍与冒号后缀相连，其余情况用空格隔开相邻标记。
  info = info
    .replace(LINE_RANGE_RE, (_full, expr: string, colon: string) => {
      rangeExprs.push(expr)
      return colon || ' '
    })
    .trim()

  let showLineNumbers = false
  let startLine = 1
  const lineNumbersMatch = LINE_NUMBERS_RE.exec(info)
  if (lineNumbersMatch) {
    showLineNumbers = true
    if (lineNumbersMatch[1]) startLine = Math.max(1, Number.parseInt(lineNumbersMatch[1], 10))
    if (lineNumbersMatch.index === 0) info = ''
  }

  let lang = (info.split(/\s/, 1)[0] ?? '').toLowerCase()
  const colonIdx = lang.indexOf(':')
  if (colonIdx !== -1) {
    const suffixMatch = /^line-numbers(?:=(\d+))?$/.exec(lang.slice(colonIdx + 1))
    lang = lang.slice(0, colonIdx)
    if (suffixMatch) {
      showLineNumbers = true
      if (suffixMatch[1]) startLine = Math.max(1, Number.parseInt(suffixMatch[1], 10))
    }
  }

  return { lang, title, highlightLines: parseLineRanges(rangeExprs), showLineNumbers, startLine }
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
      return line.slice(0, match.index).trimEnd()
    }
    if (lang === 'diff') {
      // `---` 与 `+++` 只有成对相邻出现时才是文件头，单独出现则是内容以 -- / ++ 开头的增删行。
      const isFileHeader =
        (line.startsWith('---') && lines[idx + 1]?.startsWith('+++')) ||
        (line.startsWith('+++') && lines[idx - 1]?.startsWith('---'))
      if (isFileHeader) return line
      if (line.startsWith('+')) addedLines.add(lineNum)
      else if (line.startsWith('-')) removedLines.add(lineNum)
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
    colorReplacements: CODE_COLOR_FIXES[shikiTheme],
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
