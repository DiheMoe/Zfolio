import { escapeStyleTag } from '../domain/html-escape.js'
import type { ImageFormat } from '../domain/types.js'
import { buildInlineAssetPrefix, resolveAssetKey } from '../markdown/parser.js'

export interface HtmlRenderSpec {
  html: string
  css?: string
  width: number
  height?: number
  selector?: string
  transparent: boolean
  assets: Record<string, string>
  format: ImageFormat
  scale: number
  quality: number
  compress: boolean
  maxHeight: number
}

// 仅恢复 chromium_headless_shell 缺失的基础标签 display 行为，不覆盖调用方排版样式。
const HEADLESS_UA_RESET = String.raw`
head, title, meta, link, style, script { display: none; }
html, body, div, p, pre, blockquote, aside,
h1, h2, h3, h4, h5, h6,
ul, ol, dl, dt, dd,
section, article, header, footer, nav, main, figure, figcaption, hr {
  display: block;
}
li { display: list-item; }
table { display: table; }
caption { display: table-caption; }
colgroup { display: table-column-group; }
col { display: table-column; }
thead { display: table-header-group; }
tbody { display: table-row-group; }
tfoot { display: table-footer-group; }
tr { display: table-row; }
th, td { display: table-cell; }
html, body {
  margin: 0;
  padding: 0;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
`

const FULL_DOC_RE = /^\s*(?:<!doctype\s+html|<html[\s>])/i

function rewriteAssetUrls(
  input: string,
  assets: Record<string, string>,
  inlineAssetScope?: string,
): string {
  const keys = Object.keys(assets)
  if (keys.length === 0) return input
  const keySet = new Set(keys)
  const prefix = buildInlineAssetPrefix(inlineAssetScope)
  return input.replace(/asset:\/\/([^\s"'()<>]+)/g, (match, rawKey: string) => {
    const matchedKey = resolveAssetKey(rawKey, keySet)
    if (matchedKey === null) return match
    return `${prefix}${encodeURIComponent(matchedKey)}`
  })
}

export interface ComposedHtml {
  document: string
  captureSelector: string
}

export function composeRawHtml(
  spec: HtmlRenderSpec,
  locale: string,
  customFontsCss = '',
  inlineAssetScope?: string,
): ComposedHtml {
  const html = rewriteAssetUrls(spec.html, spec.assets, inlineAssetScope)
  const css = spec.css
    ? escapeStyleTag(rewriteAssetUrls(spec.css, spec.assets, inlineAssetScope))
    : ''
  const bgCss = spec.transparent
    ? 'html, body { background: transparent !important; }'
    : ''
  const fontsTag = customFontsCss ? `<style data-zfolio-fonts>${customFontsCss}</style>` : ''

  if (FULL_DOC_RE.test(html)) {
    const injectedHead =
      `${fontsTag}<style data-zfolio-ua-reset>${HEADLESS_UA_RESET}\n${bgCss}</style>` +
      (css ? `<style data-zfolio-custom>${css}</style>` : '')

    let document: string
    if (/<head[\s>]/i.test(html)) {
      document = html.replace(/<head([^>]*)>/i, `<head$1>\n${injectedHead}`)
    } else if (/<html[^>]*>/i.test(html)) {
      document = html.replace(/<html([^>]*)>/i, `<html$1>\n<head>${injectedHead}</head>`)
    } else {
      document = `${injectedHead}\n${html}`
    }

    return {
      document,
      captureSelector: spec.selector ?? 'body',
    }
  }

  const heightRule = spec.height ? `height: ${spec.height}px; overflow: hidden;` : ''
  const rootStyle = `#zf-root { width: ${spec.width}px; ${heightRule} box-sizing: border-box; }`

  const document = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zfolio HTML</title>
${fontsTag}
<style data-zfolio-ua-reset>${HEADLESS_UA_RESET}\n${bgCss}\n${rootStyle}</style>
${css ? `<style data-zfolio-custom>${css}</style>` : ''}
</head>
<body>
<div id="zf-root">${html}</div>
</body>
</html>`

  return {
    document,
    captureSelector: spec.selector ?? '#zf-root',
  }
}
