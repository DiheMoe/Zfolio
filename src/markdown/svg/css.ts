const URL_FUNC_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi

export function decodeXmlEntities(input: string): string {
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

export function escapeAttrValue(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function rewriteLocalUrls(value: string, idPrefix: string): string {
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

export function sanitizeInlineStyle(raw: string, idPrefix: string): string {
  const withoutAtImport = raw.replace(/@import\b[^;]*(?:;|$)/gi, '')
  const withoutExpr = withoutAtImport.replace(/expression\s*\([^)]*\)/gi, '')
  return rewriteLocalUrls(withoutExpr, idPrefix).trim()
}

export function sanitizeStyleElement(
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
