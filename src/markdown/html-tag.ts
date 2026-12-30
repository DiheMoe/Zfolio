export interface HtmlTag {
  name: string
  closing: boolean
  selfClosing: boolean
  attrs: string
  end: number
}

// 属性段只用一个 [^<>]* 捕获，再在代码里去空白；若拆成多个相邻的空白量词，未闭合标签会触发立方级回溯。
const TAG_RE = /<(\/?)([a-z][a-z0-9]*)((?:\s[^<>]*)?)(\/?)>/iy

export function matchHtmlTag(src: string, pos: number, max: number): HtmlTag | null {
  if (src.charCodeAt(pos) !== 0x3c) return null
  TAG_RE.lastIndex = pos
  const match = TAG_RE.exec(src)
  if (!match || TAG_RE.lastIndex > max) return null

  let attrs = match[3]!.trim()
  let selfClosing = match[4] === '/'
  if (attrs.endsWith('/')) {
    selfClosing = true
    attrs = attrs.slice(0, -1).trimEnd()
  }
  return {
    name: match[2]!.toLowerCase(),
    closing: match[1] === '/',
    selfClosing,
    attrs,
    end: TAG_RE.lastIndex,
  }
}

/** 若 src[pos, max) 以 </name> 结尾，返回该闭合标签的起始下标，否则返回 -1。 */
export function trailingCloseTagStart(src: string, pos: number, max: number, name: string): number {
  if (max <= pos || src.charCodeAt(max - 1) !== 0x3e) return -1
  const lt = src.lastIndexOf('<', max - 1)
  if (lt < pos) return -1
  const tag = matchHtmlTag(src, lt, max)
  return tag?.closing && tag.name === name && tag.end === max ? lt : -1
}
