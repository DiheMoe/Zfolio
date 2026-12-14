import type MarkdownIt from 'markdown-it'
import { escapeHtml } from '../domain/html-escape.js'
import { INLINE_ASSET_ORIGIN, type RenderEnv } from './parser.js'

const MAX_SVG_BYTES = 256 * 1024
const MAX_SVG_NODES = 4000
const MAX_SVG_DEPTH = 32

const ALLOWED_TAGS = new Map<string, string>(
  [
    'svg',
    'g',
    'defs',
    'symbol',
    'use',
    'title',
    'desc',
    'switch',
    'a',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'textPath',
    'linearGradient',
    'radialGradient',
    'stop',
    'pattern',
    'clipPath',
    'mask',
    'marker',
    'filter',
    'feBlend',
    'feColorMatrix',
    'feComponentTransfer',
    'feComposite',
    'feConvolveMatrix',
    'feDiffuseLighting',
    'feDisplacementMap',
    'feDistantLight',
    'feDropShadow',
    'feFlood',
    'feFuncA',
    'feFuncB',
    'feFuncG',
    'feFuncR',
    'feGaussianBlur',
    'feMerge',
    'feMergeNode',
    'feMorphology',
    'feOffset',
    'fePointLight',
    'feSpecularLighting',
    'feSpotLight',
    'feTile',
    'feTurbulence',
    'image',
    'style',
  ].map((tag) => [tag.toLowerCase(), tag]),
)

const DROP_SUBTREE_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'audio',
  'video',
  'canvas',
  'form',
  'input',
  'textarea',
  'button',
  'select',
  'meta',
  'link',
  'base',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'listener',
  'feimage',
])

const CANONICAL_ATTRS = new Map<string, string>(
  [
    'id',
    'class',
    'style',
    'role',
    'tabindex',
    'lang',
    'xmlns',
    'xmlns:xlink',
    'version',
    'width',
    'height',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'dx',
    'dy',
    'fx',
    'fy',
    'fr',
    'd',
    'points',
    'pathLength',
    'viewBox',
    'preserveAspectRatio',
    'transform',
    'transform-origin',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'opacity',
    'color',
    'display',
    'visibility',
    'overflow',
    'clip-path',
    'clip-rule',
    'mask',
    'filter',
    'mix-blend-mode',
    'isolation',
    'paint-order',
    'vector-effect',
    'shape-rendering',
    'text-rendering',
    'image-rendering',
    'color-interpolation',
    'color-interpolation-filters',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'font-variant',
    'letter-spacing',
    'word-spacing',
    'text-anchor',
    'text-decoration',
    'dominant-baseline',
    'alignment-baseline',
    'baseline-shift',
    'writing-mode',
    'direction',
    'unicode-bidi',
    'textLength',
    'lengthAdjust',
    'startOffset',
    'method',
    'spacing',
    'side',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientUnits',
    'gradientTransform',
    'spreadMethod',
    'patternUnits',
    'patternContentUnits',
    'patternTransform',
    'clipPathUnits',
    'maskUnits',
    'maskContentUnits',
    'marker-start',
    'marker-mid',
    'marker-end',
    'markerWidth',
    'markerHeight',
    'markerUnits',
    'refX',
    'refY',
    'orient',
    'filterUnits',
    'primitiveUnits',
    'in',
    'in2',
    'result',
    'mode',
    'type',
    'values',
    'operator',
    'k1',
    'k2',
    'k3',
    'k4',
    'stdDeviation',
    'edgeMode',
    'radius',
    'flood-color',
    'flood-opacity',
    'lighting-color',
    'surfaceScale',
    'specularConstant',
    'specularExponent',
    'diffuseConstant',
    'kernelMatrix',
    'order',
    'divisor',
    'bias',
    'targetX',
    'targetY',
    'preserveAlpha',
    'scale',
    'xChannelSelector',
    'yChannelSelector',
    'azimuth',
    'elevation',
    'z',
    'pointsAtX',
    'pointsAtY',
    'pointsAtZ',
    'limitingConeAngle',
    'baseFrequency',
    'numOctaves',
    'seed',
    'stitchTiles',
    'tableValues',
    'slope',
    'intercept',
    'amplitude',
    'exponent',
    'href',
    'xlink:href',
  ].map((attr) => [attr.toLowerCase(), attr]),
)

const FRAGMENT_HREF_TAGS = new Set([
  'use',
  'textPath',
  'linearGradient',
  'radialGradient',
  'pattern',
  'a',
])

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i
const URL_FUNC_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi

interface SvgNode {
  tag: string
  attrs: Map<string, string>
  children: (SvgNode | string)[]
}

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    return full
  })
}

function escapeAttrValue(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function rewriteLocalUrls(value: string, idPrefix: string): string {
  return value.replace(URL_FUNC_RE, (_full, dq?: string, sq?: string, bare?: string) => {
    const raw = (dq ?? sq ?? bare ?? '').trim()
    if (raw.startsWith('#') && raw.length > 1) {
      const targetId = raw.slice(1)
      if (/^[a-zA-Z_][\w:.-]*$/.test(targetId)) {
        return `url(#${idPrefix}${targetId})`
      }
    }
    return 'none'
  })
}

function sanitizeInlineStyle(raw: string, idPrefix: string): string {
  const withoutAtImport = raw.replace(/@import\b[^;]*(?:;|$)/gi, '')
  const withoutExpr = withoutAtImport.replace(/expression\s*\([^)]*\)/gi, '')
  return rewriteLocalUrls(withoutExpr, idPrefix).trim()
}

function sanitizeStyleElement(
  raw: string,
  scopeClass: string,
  idPrefix: string,
  declaredIds: ReadonlySet<string>,
): string {
  const cleaned = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]*(?:;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/<\/style/gi, '')
    .replace(/[<>]/g, '')
  let rewritten = rewriteLocalUrls(cleaned, idPrefix)
  if (declaredIds.size > 0) {
    rewritten = rewritten.replace(/#([a-zA-Z_][\w:.-]*)/g, (full, id: string) =>
      declaredIds.has(id) ? `#${idPrefix}${id}` : full,
    )
  }
  const trimmed = rewritten.trim()
  if (!trimmed) return ''
  return `@scope (.${scopeClass}) {\n${trimmed}\n}`
}

function sanitizeHref(
  tag: string,
  rawValue: string,
  idPrefix: string,
  assetKeys?: ReadonlySet<string>,
): string | null {
  const value = rawValue.trim()
  if (!value) return null

  if (FRAGMENT_HREF_TAGS.has(tag)) {
    if (value.startsWith('#') && value.length > 1) {
      const targetId = value.slice(1)
      if (/^[a-zA-Z_][\w:.-]*$/.test(targetId)) {
        return `#${idPrefix}${targetId}`
      }
    }
    return null
  }

  if (tag === 'image') {
    if (SAFE_DATA_IMAGE_RE.test(value)) {
      return value
    }
    if (assetKeys && assetKeys.size > 0) {
      const stripped = value.startsWith('asset://') ? value.slice('asset://'.length) : value
      if (assetKeys.has(stripped)) {
        return `${INLINE_ASSET_ORIGIN}${encodeURIComponent(stripped)}`
      }
    }
    return null
  }

  return null
}

function parseAttributes(
  rawAttrs: string,
  tag: string,
  idPrefix: string,
  declaredIds: Set<string>,
  assetKeys?: ReadonlySet<string>,
): Map<string, string> {
  const attrs = new Map<string, string>()
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null

  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const rawName = match[1]!
    const lowerName = rawName.toLowerCase()
    if (lowerName.startsWith('on')) continue

    const isAriaOrData = lowerName.startsWith('aria-') || lowerName.startsWith('data-')
    const canonicalName = CANONICAL_ATTRS.get(lowerName) ?? (isAriaOrData ? lowerName : null)
    if (!canonicalName) continue

    const rawVal = match[2] ?? match[3] ?? match[4] ?? ''
    const decoded = decodeXmlEntities(rawVal)

    if (canonicalName === 'id') {
      const trimmed = decoded.trim()
      if (/^[a-zA-Z_][\w:.-]*$/.test(trimmed)) {
        declaredIds.add(trimmed)
        attrs.set('id', `${idPrefix}${trimmed}`)
      }
      continue
    }

    if (canonicalName === 'href' || canonicalName === 'xlink:href') {
      const safeHref = sanitizeHref(tag, decoded, idPrefix, assetKeys)
      if (safeHref !== null) {
        attrs.set(canonicalName, safeHref)
      }
      continue
    }

    if (canonicalName === 'style') {
      const safeStyle = sanitizeInlineStyle(decoded, idPrefix)
      if (safeStyle) {
        attrs.set('style', safeStyle)
      }
      continue
    }

    if (canonicalName === 'xmlns' || canonicalName === 'xmlns:xlink') {
      if (
        decoded.trim() === 'http://www.w3.org/2000/svg' ||
        decoded.trim() === 'http://www.w3.org/1999/xlink'
      ) {
        attrs.set(canonicalName, decoded.trim())
      }
      continue
    }

    const safeVal = decoded.includes('url(') ? rewriteLocalUrls(decoded, idPrefix) : decoded
    attrs.set(canonicalName, safeVal)
  }

  return attrs
}

interface ParsedOpenTag {
  name: string
  rawAttrs: string
  selfClosing: boolean
  endPos: number
}

function readOpenTag(src: string, start: number, limit: number): ParsedOpenTag | null {
  if (src.charCodeAt(start) !== 0x3c) return null
  let pos = start + 1
  if (pos >= limit) return null

  const first = src.charCodeAt(pos)
  const isAlpha = (first >= 65 && first <= 90) || (first >= 97 && first <= 122)
  if (!isAlpha) return null

  const nameStart = pos
  pos++
  while (pos < limit) {
    const c = src.charCodeAt(pos)
    const ok =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 95 ||
      c === 45 ||
      c === 58
    if (!ok) break
    pos++
  }
  const name = src.slice(nameStart, pos)

  if (pos < limit) {
    const ch = src.charCodeAt(pos)
    const isSpace = ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12
    if (!isSpace && ch !== 47 && ch !== 62) return null
  }

  const attrsStart = pos
  let quote = 0
  while (pos < limit) {
    const c = src.charCodeAt(pos)
    if (quote !== 0) {
      if (c === quote) quote = 0
      pos++
      continue
    }
    if (c === 34 || c === 39) {
      quote = c
      pos++
      continue
    }
    if (c === 60) return null
    if (c === 62) {
      let attrsEnd = pos
      let selfClosing = false
      let back = pos - 1
      while (back >= attrsStart) {
        const bc = src.charCodeAt(back)
        if (bc === 32 || bc === 9 || bc === 10 || bc === 13 || bc === 12) {
          back--
          continue
        }
        if (bc === 47) {
          selfClosing = true
          attrsEnd = back
        }
        break
      }
      return {
        name,
        rawAttrs: src.slice(attrsStart, attrsEnd),
        selfClosing,
        endPos: pos + 1,
      }
    }
    pos++
  }

  return null
}

export interface SanitizeSvgOptions {
  idPrefix: string
  assetKeys?: ReadonlySet<string>
}

export function sanitizeSvg(raw: string, opts: SanitizeSvgOptions): string | null {
  if (raw.length === 0 || raw.length > MAX_SVG_BYTES) return null

  const scopeClass = `${opts.idPrefix}scope`
  const declaredIds = new Set<string>()
  const stack: SvgNode[] = []
  let root: SvgNode | null = null
  let dropDepth = 0
  let nodeCount = 0
  let pos = 0

  while (pos < raw.length) {
    const lt = raw.indexOf('<', pos)
    if (lt === -1) {
      if (dropDepth === 0 && stack.length > 0) {
        stack[stack.length - 1]!.children.push(decodeXmlEntities(raw.slice(pos)))
      }
      break
    }

    if (lt > pos && dropDepth === 0 && stack.length > 0) {
      stack[stack.length - 1]!.children.push(decodeXmlEntities(raw.slice(pos, lt)))
    }

    if (raw.startsWith('<!--', lt)) {
      const endComment = raw.indexOf('-->', lt + 4)
      if (endComment === -1) return null
      pos = endComment + 3
      continue
    }

    if (raw.startsWith('<![CDATA[', lt)) {
      const endCdata = raw.indexOf(']]>', lt + 9)
      if (endCdata === -1) return null
      if (dropDepth === 0 && stack.length > 0) {
        stack[stack.length - 1]!.children.push(raw.slice(lt + 9, endCdata))
      }
      pos = endCdata + 3
      continue
    }

    if (raw.startsWith('<?', lt) || raw.startsWith('<!', lt)) {
      const endMeta = raw.indexOf('>', lt + 2)
      if (endMeta === -1) return null
      pos = endMeta + 1
      continue
    }

    if (raw.startsWith('</', lt)) {
      const gt = raw.indexOf('>', lt + 2)
      if (gt === -1) return null
      const closeName = raw.slice(lt + 2, gt).trim().toLowerCase()
      pos = gt + 1

      if (dropDepth > 0) {
        dropDepth--
        continue
      }

      const canonical = ALLOWED_TAGS.get(closeName)
      if (!canonical) continue

      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.tag === canonical) {
          stack.length = i
          break
        }
      }
      continue
    }

    const openTag = readOpenTag(raw, lt, raw.length)
    if (!openTag) return null

    const lowerTag = openTag.name.toLowerCase()
    const selfClosing = openTag.selfClosing
    pos = openTag.endPos

    if (dropDepth > 0) {
      if (!selfClosing) dropDepth++
      continue
    }

    if (DROP_SUBTREE_TAGS.has(lowerTag)) {
      if (!selfClosing) dropDepth++
      continue
    }

    const canonicalTag = ALLOWED_TAGS.get(lowerTag)
    if (root === null) {
      if (canonicalTag !== 'svg') return null
    } else if (!canonicalTag) {
      continue
    } else if (canonicalTag === 'svg' && stack.length === 0) {
      return null
    }

    nodeCount++
    if (nodeCount > MAX_SVG_NODES || stack.length >= MAX_SVG_DEPTH) {
      return null
    }

    const attrs = parseAttributes(
      openTag.rawAttrs,
      canonicalTag,
      opts.idPrefix,
      declaredIds,
      opts.assetKeys,
    )
    const node: SvgNode = { tag: canonicalTag, attrs, children: [] }

    if (root === null) {
      root = node
      if (!attrs.has('xmlns')) {
        attrs.set('xmlns', 'http://www.w3.org/2000/svg')
      }
    } else if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node)
    }

    if (!selfClosing) {
      stack.push(node)
    }
  }

  if (!root || stack.length !== 0) return null

  let hasStyleElement = false
  const serialize = (node: SvgNode): string => {
    if (node.tag === 'style') {
      const text = node.children
        .filter((child): child is string => typeof child === 'string')
        .join('')
      const safeCss = sanitizeStyleElement(text, scopeClass, opts.idPrefix, declaredIds)
      if (!safeCss) return ''
      hasStyleElement = true
      return `<style>${safeCss}</style>`
    }

    const serializedChildren = node.children
      .map((child) => (typeof child === 'string' ? escapeHtml(child) : serialize(child)))
      .join('')

    let attrStr = ''
    for (const [key, val] of node.attrs) {
      attrStr += ` ${key}="${escapeAttrValue(val)}"`
    }

    if (serializedChildren.length === 0 && node.tag !== 'svg') {
      return `<${node.tag}${attrStr}/>`
    }
    return `<${node.tag}${attrStr}>${serializedChildren}</${node.tag}>`
  }

  const innerHtml = root.children
    .map((child) => (typeof child === 'string' ? escapeHtml(child) : serialize(child)))
    .join('')

  if (hasStyleElement) {
    const existingClass = root.attrs.get('class')
    root.attrs.set('class', existingClass ? `${existingClass} ${scopeClass}` : scopeClass)
  }

  let rootAttrs = ''
  for (const [key, val] of root.attrs) {
    rootAttrs += ` ${key}="${escapeAttrValue(val)}"`
  }

  return `<svg${rootAttrs}>${innerHtml}</svg>`
}

function findSvgEnd(src: string, startPos: number, endPos: number): number {
  const firstOpen = readOpenTag(src, startPos, endPos)
  if (!firstOpen || firstOpen.name.toLowerCase() !== 'svg') return -1
  if (firstOpen.selfClosing) return firstOpen.endPos

  let depth = 1
  let pos = firstOpen.endPos

  while (pos < endPos) {
    const lt = src.indexOf('<', pos)
    if (lt === -1 || lt >= endPos) return -1

    if (src.startsWith('<!--', lt)) {
      const endComment = src.indexOf('-->', lt + 4)
      if (endComment === -1 || endComment + 3 > endPos) return -1
      pos = endComment + 3
      continue
    }

    if (src.startsWith('<![CDATA[', lt)) {
      const endCdata = src.indexOf(']]>', lt + 9)
      if (endCdata === -1 || endCdata + 3 > endPos) return -1
      pos = endCdata + 3
      continue
    }

    if (src.startsWith('</', lt)) {
      const gt = src.indexOf('>', lt + 2)
      if (gt === -1 || gt >= endPos) return -1
      if (src.slice(lt + 2, gt).trim().toLowerCase() === 'svg') {
        depth--
        pos = gt + 1
        if (depth === 0) return pos
        continue
      }
      pos = gt + 1
      continue
    }

    const nestedOpen = readOpenTag(src, lt, endPos)
    if (nestedOpen) {
      if (nestedOpen.name.toLowerCase() === 'svg' && !nestedOpen.selfClosing) {
        depth++
      }
      pos = nestedOpen.endPos
      continue
    }

    pos = lt + 1
  }

  return -1
}

function skipSvgPreamble(src: string, start: number, limit: number): number {
  let pos = start
  while (pos < limit) {
    while (pos < limit && /\s/.test(src[pos]!)) pos++
    if (pos >= limit) break

    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4)
      if (end === -1 || end + 3 > limit) return -1
      pos = end + 3
      continue
    }

    if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2)
      if (end === -1 || end + 2 > limit) return -1
      pos = end + 2
      continue
    }

    if (/^<!doctype\b/i.test(src.slice(pos, Math.min(limit, pos + 10)))) {
      let i = pos + 9
      let bracketDepth = 0
      let quote = 0
      let closed = false
      while (i < limit) {
        const c = src.charCodeAt(i)
        if (quote !== 0) {
          if (c === quote) quote = 0
        } else if (c === 34 || c === 39) {
          quote = c
        } else if (c === 91) {
          bracketDepth++
        } else if (c === 93 && bracketDepth > 0) {
          bracketDepth--
        } else if (c === 62 && bracketDepth === 0) {
          pos = i + 1
          closed = true
          break
        }
        i++
      }
      if (!closed) return -1
      continue
    }

    break
  }
  return pos
}

function isOnlyWhitespaceOrComments(src: string, start: number, limit: number): boolean {
  let pos = start
  while (pos < limit) {
    while (pos < limit && /\s/.test(src[pos]!)) pos++
    if (pos >= limit) return true
    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4)
      if (end === -1 || end + 3 > limit) return false
      pos = end + 3
      continue
    }
    return false
  }
  return true
}

export function extractStandaloneSvg(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_SVG_BYTES) return null
  const start = skipSvgPreamble(raw, 0, raw.length)
  if (start === -1 || start >= raw.length) return null
  if (!/^<svg(?=[\s/>])/i.test(raw.slice(start, Math.min(raw.length, start + 6)))) {
    return null
  }
  const end = findSvgEnd(raw, start, raw.length)
  if (end === -1) return null
  if (!isOnlyWhitespaceOrComments(raw, end, raw.length)) return null
  return raw.slice(start, end)
}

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

      while (nextLine < endLine) {
        const lineStart = state.bMarks[nextLine]! + (nextLine === startLine ? state.tShift[nextLine]! : 0)
        const lineEnd = state.eMarks[nextLine]!
        chunk += (nextLine === startLine ? '' : '\n') + state.src.slice(lineStart, lineEnd)
        foundEnd = findSvgEnd(chunk, 0, chunk.length)
        nextLine++
        if (foundEnd !== -1) break
        if (chunk.length > MAX_SVG_BYTES) return false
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
    })
    if (!sanitized) {
      return escapeHtml(raw)
    }
    return `<span class="zf-svg-inline">${sanitized}</span>`
  }
}
