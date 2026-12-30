import { escapeHtml, escapeStyleTag } from '../domain/html-escape.js'
import type {
  LoadedTemplate,
  MarkdownFeatures,
  PaletteDefinition,
  RenderMeta,
  StyleOverrides,
} from '../domain/types.js'
import { BASE_CSS } from './base-css.js'

export const VIRTUAL_ASSET_ORIGIN = 'https://zfolio.local/assets'

const DEFAULT_FONT_SANS =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "LXGW WenKai", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'
const DEFAULT_FONT_SERIF =
  '"Source Serif 4", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", Georgia, "Times New Roman", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", serif'
const DEFAULT_FONT_MONO =
  '"JetBrains Mono", "LXGW WenKai Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", monospace'

function safeCssValue(value: string): string {
  return value.replace(/[;{}<>]/g, '')
}

function buildHeaderHtml(meta: RenderMeta): string {
  const hasAny = Boolean(
    meta.badge || meta.title || meta.subtitle || (meta.tags && meta.tags.length > 0),
  )
  if (!hasAny) return ''

  const parts: string[] = ['<header class="zf-header">']
  if (meta.badge || meta.timestamp) {
    parts.push('<div class="zf-header-top">')
    if (meta.badge) {
      parts.push(`<span class="zf-badge">${escapeHtml(meta.badge)}</span>`)
    }
    if (meta.timestamp) {
      parts.push(`<span class="zf-header-time">${escapeHtml(meta.timestamp)}</span>`)
    }
    parts.push('</div>')
  }
  if (meta.title) {
    parts.push(`<div class="zf-doc-title">${escapeHtml(meta.title)}</div>`)
  }
  if (meta.subtitle) {
    parts.push(`<div class="zf-doc-subtitle">${escapeHtml(meta.subtitle)}</div>`)
  }
  if (meta.tags && meta.tags.length > 0) {
    const chips = meta.tags
      .map((tag) => `<span class="zf-tag">${escapeHtml(tag)}</span>`)
      .join('')
    parts.push(`<div class="zf-tags">${chips}</div>`)
  }
  parts.push('</header>')
  return parts.join('')
}

function buildFooterHtml(
  meta: RenderMeta,
  includePageSlot: boolean,
  qrcodeSvg?: string,
): string {
  const leftPieces: string[] = []
  if (meta.author) leftPieces.push(escapeHtml(meta.author))
  if (meta.footer) leftPieces.push(escapeHtml(meta.footer))
  const leftText = leftPieces.join(' · ')
  const rightTime = !meta.badge && meta.timestamp ? escapeHtml(meta.timestamp) : ''
  const qrHtml = qrcodeSvg
    ? '<div class="zf-qr">' +
      (meta.qrcode?.label
        ? `<span class="zf-qr-label">${escapeHtml(meta.qrcode.label)}</span>`
        : '') +
      `<span class="zf-qr-box">${qrcodeSvg}</span>` +
      '</div>'
    : ''

  if (!leftText && !rightTime && !includePageSlot && !qrHtml) return ''

  return (
    '<footer class="zf-footer">' +
    `<div class="zf-footer-left">${leftText}</div>` +
    '<div class="zf-footer-right">' +
    (rightTime ? `<span class="zf-footer-time">${rightTime}</span>` : '') +
    '<span class="zf-page-indicator"></span>' +
    qrHtml +
    '</div>' +
    '</footer>'
  )
}

function buildWatermarkHtml(watermark?: string): string {
  if (!watermark) return ''
  const escaped = escapeHtml(watermark)
  const items = Array.from({ length: 12 }, () => `<span class="zf-watermark-item">${escaped}</span>`).join('')
  return `<div class="zf-watermark" aria-hidden="true">${items}</div>`
}

export function resolveEffectiveWidth(template: LoadedTemplate, style: StyleOverrides): number {
  if (style.width !== undefined) return style.width
  if (style.preset === 'mobile') return 520
  return template.manifest.defaults.width
}

function buildTokenCss(
  template: LoadedTemplate,
  palette: PaletteDefinition,
  style: StyleOverrides,
): string {
  const { defaults } = template.manifest
  const width = resolveEffectiveWidth(template, style)
  const padding =
    style.padding ?? (style.preset === 'mobile' ? Math.min(defaults.padding, 22) : defaults.padding)
  const fontSize =
    style.fontSize ?? (style.preset === 'mobile' ? Math.max(defaults.fontSize, 15.5) : defaults.fontSize)
  const lineHeight = style.lineHeight ?? defaults.lineHeight
  const borderRadius = style.borderRadius ?? defaults.borderRadius
  const codeWrap = style.codeWrap ?? true

  const t = palette.tokens
  const accent = style.accent ? safeCssValue(style.accent) : t.accent
  const accentSoft = style.accent
    ? `color-mix(in srgb, ${accent} 13%, transparent)`
    : t.accentSoft
  // 与图表首个系列同色：个别配色的强调色过浅，另有专门的图表色。
  const gaugeFill = style.accent ? accent : (palette.chartColors?.[0] ?? accent)
  const bg = style.background ? safeCssValue(style.background) : t.bg
  const canvasBg = style.background ? safeCssValue(style.background) : t.canvasBg
  const fontSans = style.fontFamily ? safeCssValue(style.fontFamily) : DEFAULT_FONT_SANS
  const fontMono = style.codeFontFamily ? safeCssValue(style.codeFontFamily) : DEFAULT_FONT_MONO

  return `:root {
  --zf-width: ${width}px;
  --zf-padding: ${padding}px;
  --zf-font-size: ${fontSize}px;
  --zf-line-height: ${lineHeight};
  --zf-radius: ${borderRadius}px;
  --zf-font-sans: ${fontSans};
  --zf-font-serif: ${DEFAULT_FONT_SERIF};
  --zf-font-mono: ${fontMono};
  --zf-bg: ${bg};
  --zf-canvas-bg: ${canvasBg};
  --zf-surface: ${t.surface};
  --zf-surface-muted: ${t.surfaceMuted};
  --zf-fg: ${t.fg};
  --zf-muted: ${t.muted};
  --zf-border: ${t.border};
  --zf-border-strong: ${t.borderStrong};
  --zf-accent: ${accent};
  --zf-accent-soft: ${accentSoft};
  --zf-gauge-fill: ${gaugeFill};
  --zf-link: ${t.link};
  --zf-code-bg: ${t.codeBg};
  --zf-code-fg: ${t.codeFg};
  --zf-pre-bg: ${t.preBg};
  --zf-pre-header-bg: ${t.preHeaderBg};
  --zf-table-head-bg: ${t.tableHeadBg};
  --zf-table-stripe: ${t.tableStripe};
  --zf-quote-bg: ${t.quoteBg};
  --zf-quote-border: ${t.quoteBorder};
  --zf-shadow: ${t.shadow};
  --zf-watermark: ${t.watermark};
  --zf-code-white-space: ${codeWrap ? 'pre-wrap' : 'pre'};
  --zf-code-overflow-wrap: ${codeWrap ? 'anywhere' : 'normal'};
  --zf-code-word-break: ${codeWrap ? 'break-word' : 'normal'};
}`
}

export interface ComposeDocumentInput {
  template: LoadedTemplate
  palette: PaletteDefinition
  bodyHtml: string
  meta: RenderMeta
  style: StyleOverrides
  features: MarkdownFeatures
  includePageSlot: boolean
  locale: string
  qrcodeSvg?: string
  customFontsCss?: string
}

export function composeHtmlDocument(input: ComposeDocumentInput): string {
  const {
    template,
    palette,
    bodyHtml,
    meta,
    style,
    features,
    includePageSlot,
    locale,
    qrcodeSvg,
    customFontsCss,
  } = input

  const headerHtml = buildHeaderHtml(meta)
  const footerHtml = buildFooterHtml(meta, includePageSlot, qrcodeSvg)
  const watermarkHtml = buildWatermarkHtml(meta.watermark)
  const bodySlot = `<div class="zf-prose">${bodyHtml}</div>`

  const replacements: Record<string, string> = {
    header: headerHtml,
    body: bodySlot,
    footer: footerHtml,
    watermark: watermarkHtml,
    pageIndicator: '<span class="zf-page-indicator"></span>',
    title: escapeHtml(meta.title ?? ''),
    subtitle: escapeHtml(meta.subtitle ?? ''),
    badge: escapeHtml(meta.badge ?? ''),
    author: escapeHtml(meta.author ?? ''),
    timestamp: escapeHtml(meta.timestamp ?? ''),
    footerText: escapeHtml(meta.footer ?? ''),
  }

  const renderedLayout = template.layoutHtml.replace(
    /\{\{([a-zA-Z0-9_]+)\}\}/g,
    (match, key: string) => (key in replacements ? replacements[key]! : match),
  )

  const tokenCss = buildTokenCss(template, palette, style)
  const safeTemplateCss = escapeStyleTag(template.styleCss)
  const fontsBlock = customFontsCss ? `<style id="zf-fonts-css">${customFontsCss}</style>` : ''
  const customCss = style.customCss
    ? `<style id="zf-custom-css">${escapeStyleTag(style.customCss)}</style>`
    : ''
  const katexLink = features.math
    ? `<link rel="stylesheet" href="${VIRTUAL_ASSET_ORIGIN}/katex/katex.min.css">`
    : ''
  const mermaidScript = features.mermaid
    ? `<script src="${VIRTUAL_ASSET_ORIGIN}/mermaid/mermaid.min.js"></script>`
    : ''
  const echartsScript = features.echarts
    ? `<script src="${VIRTUAL_ASSET_ORIGIN}/echarts/echarts.min.js"></script>`
    : ''

  return `<!doctype html>
<html lang="${escapeHtml(locale)}" data-template="${escapeHtml(template.manifest.name)}" data-palette="${escapeHtml(palette.name)}" data-dark="${palette.isDark ? 'true' : 'false'}" data-preset="${style.preset ?? 'desktop'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zfolio</title>
${katexLink}
${fontsBlock}
<style>${tokenCss}</style>
<style>${BASE_CSS}</style>
<style>${safeTemplateCss}</style>
${customCss}
</head>
<body>
<div id="zf-root" class="zf-shell">
${renderedLayout}
</div>
${mermaidScript}
${echartsScript}
</body>
</html>`
}
