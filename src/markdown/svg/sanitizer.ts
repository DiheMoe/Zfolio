import { escapeHtml } from '../../domain/html-escape.js'
import { buildInlineAssetPrefix, resolveAssetKey } from '../parser.js'
import {
  ALLOWED_TAGS,
  CANONICAL_ATTRS,
  DROP_SUBTREE_TAGS,
  FRAGMENT_HREF_TAGS,
  MAX_SVG_BYTES,
  MAX_SVG_DEPTH,
  MAX_SVG_NODES,
  SAFE_DATA_IMAGE_RE,
} from './allowlist.js'
import {
  decodeXmlEntities,
  escapeAttrValue,
  rewriteLocalUrls,
  sanitizeInlineStyle,
  sanitizeStyleElement,
} from './css.js'
import { readOpenTag } from './scanner.js'

interface SvgNode {
  tag: string
  attrs: Map<string, string>
  children: (SvgNode | string)[]
}

function sanitizeHref(
  tag: string,
  rawValue: string,
  idPrefix: string,
  assetKeys?: ReadonlySet<string>,
  inlineAssetPrefix = buildInlineAssetPrefix(),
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
      const matchedKey = resolveAssetKey(value, assetKeys)
      if (matchedKey !== null) {
        return `${inlineAssetPrefix}${encodeURIComponent(matchedKey)}`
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
  inlineAssetPrefix?: string,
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
      const safeHref = sanitizeHref(tag, decoded, idPrefix, assetKeys, inlineAssetPrefix)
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

export interface SanitizeSvgOptions {
  idPrefix: string
  assetKeys?: ReadonlySet<string>
  inlineAssetPrefix?: string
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
      opts.inlineAssetPrefix,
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
