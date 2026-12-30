import type { Page } from 'playwright-core'

// 注意：所有传给 page.evaluate 的回调均不声明具名内部函数，避免 tsx (esbuild keepNames) 注入 __name 辅助调用。

export interface OversizedContainer {
  /** 内容容器上 data-zf-scope 的值。 */
  id: number
  innerBudget: number
}

/** 将超高的纯行内块（段落、单行安全 HTML 块、定义列表条目）按真实排版高度拆成多个同类块。 */
export async function splitOversizedParagraphs(
  page: Page,
  scope: string,
  maxBlockBudget: number,
): Promise<void> {
  await page.evaluate(
    ({ scopeSelector, budget }) => {
      const parent = document.querySelector<HTMLElement>(scopeSelector)
      if (!parent) return

      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      const inlineSplitTags = new Set([
        'STRONG',
        'EM',
        'B',
        'I',
        'U',
        'S',
        'DEL',
        'INS',
        'MARK',
        'SMALL',
        'SPAN',
        'A',
      ])

      for (const target of Array.from(parent.children) as HTMLElement[]) {
        if (!target.matches('p, dt, dd, .zf-html-text')) continue
        if (target.getBoundingClientRect().height <= budget) continue

        const pTokens: Node[] = []
        for (const node of Array.from(target.childNodes)) {
          let rawText = ''
          let wrapper: HTMLElement | null = null

          if (node.nodeType === 3) {
            rawText = node.textContent ?? ''
          } else if (node.nodeType === 1) {
            const el = node as HTMLElement
            if (
              inlineSplitTags.has(el.tagName) &&
              el.getBoundingClientRect().height > budget &&
              el.children.length === 0
            ) {
              rawText = el.textContent ?? ''
              wrapper = el
            } else {
              pTokens.push(el.cloneNode(true))
              continue
            }
          } else {
            continue
          }

          if (!rawText) continue
          let buf = ''
          let count = 0
          for (const { segment: g } of segmenter.segment(rawText)) {
            buf += g
            count++
            if ((count >= 4 && /[\s，。！？；：、,.!?;:]/.test(g)) || count >= 16) {
              if (wrapper) {
                const wrap = wrapper.cloneNode(false) as HTMLElement
                wrap.textContent = buf
                pTokens.push(wrap)
              } else {
                pTokens.push(document.createTextNode(buf))
              }
              buf = ''
              count = 0
            }
          }
          if (buf) {
            if (wrapper) {
              const wrap = wrapper.cloneNode(false) as HTMLElement
              wrap.textContent = buf
              pTokens.push(wrap)
            } else {
              pTokens.push(document.createTextNode(buf))
            }
          }
        }

        if (pTokens.length <= 1) continue

        const probe = target.cloneNode(false) as HTMLElement
        parent.insertBefore(probe, target)
        const pFrag = document.createDocumentFragment()
        let offset = 0

        while (offset < pTokens.length) {
          let lo = 1
          let hi = pTokens.length - offset
          let best = 1
          while (lo <= hi) {
            const mid = (lo + hi) >> 1
            probe.replaceChildren()
            for (let t = offset; t < offset + mid; t++) {
              probe.appendChild(pTokens[t]!.cloneNode(true))
            }
            if (probe.getBoundingClientRect().height <= budget) {
              best = mid
              lo = mid + 1
            } else {
              hi = mid - 1
            }
          }
          const chunk = target.cloneNode(false) as HTMLElement
          for (let t = offset; t < offset + best; t++) {
            chunk.appendChild(pTokens[t]!)
          }
          pFrag.appendChild(chunk)
          offset += best
        }

        probe.remove()
        if (pFrag.childNodes.length > 1) {
          target.replaceWith(pFrag)
        }
      }
    },
    { scopeSelector: scope, budget: maxBlockBudget },
  )
}

/**
 * 将超高容器按子块拆成多个同样式的外壳。调用前其子块已各自拆到 innerBudget 以内。
 * callout / details 的标题只保留在第一段。
 */
export async function splitOversizedContainers(
  page: Page,
  containers: OversizedContainer[],
): Promise<void> {
  await page.evaluate((targets) => {
    for (const { id, innerBudget } of targets) {
      const body = document.querySelector<HTMLElement>(`[data-zf-scope="${id}"]`)
      if (!body) continue
      const hasShell = body.matches('.zf-callout-body, .zf-details-body')
      const shell = hasShell ? body.parentElement! : body

      const innerBlocks = Array.from(body.children) as HTMLElement[]
      if (innerBlocks.length <= 1) continue

      const heights = innerBlocks.map((blk) => {
        const style = getComputedStyle(blk)
        const margin = Math.max(
          Number.parseFloat(style.marginTop) || 0,
          Number.parseFloat(style.marginBottom) || 0,
        )
        return blk.getBoundingClientRect().height + margin
      })

      const chunks: HTMLElement[][] = []
      let group: HTMLElement[] = []
      let groupHeight = 0
      for (let i = 0; i < innerBlocks.length; i++) {
        const blk = innerBlocks[i]!
        // 标题和定义列表的术语不单独留在一段末尾。
        const keepWithNext = /^(H[1-6]|DT)$/.test(blk.tagName) ? (heights[i + 1] ?? 0) : 0
        const projected = groupHeight + heights[i]! + Math.min(keepWithNext, innerBudget * 0.45)
        if (group.length > 0 && projected > innerBudget) {
          chunks.push(group)
          group = []
          groupHeight = 0
        }
        group.push(blk)
        groupHeight += heights[i]!
      }
      if (group.length > 0) chunks.push(group)
      if (chunks.length <= 1) continue

      const headerNode = hasShell
        ? shell.querySelector<HTMLElement>(':scope > .zf-callout-title, :scope > .zf-details-summary')
        : null
      const fragment = document.createDocumentFragment()
      for (let c = 0; c < chunks.length; c++) {
        const cloneShell = shell.cloneNode(false) as HTMLElement
        let cloneBody = cloneShell
        if (hasShell) {
          if (c === 0 && headerNode) cloneShell.appendChild(headerNode)
          cloneBody = body.cloneNode(false) as HTMLElement
          cloneShell.appendChild(cloneBody)
        }
        cloneBody.append(...chunks[c]!)
        fragment.appendChild(cloneShell)
      }
      shell.replaceWith(fragment)
    }
  }, containers)
}

/**
 * splitBy 为 h2 / hr 时，将安全 HTML 容器在内部的分页点处拆开，使其与顶层标题、分隔线行为一致。
 * flex / grid 等并排布局不拆，以免破坏版式。
 */
export async function splitHtmlBlocksAtBreaks(page: Page, mode: 'h2' | 'hr'): Promise<void> {
  await page.evaluate((splitMode) => {
    const prose = document.querySelector<HTMLElement>('#zf-root .zf-prose')
    if (!prose) return

    // 逆文档序处理，保证内层容器先于外层拆分。
    const wrappers = Array.from(prose.querySelectorAll<HTMLElement>('.zf-html-block')).reverse()
    const splittable = new Set<Element>()
    for (const wrapper of [...wrappers].reverse()) {
      const parentOk = wrapper.parentElement === prose || splittable.has(wrapper.parentElement!)
      if (parentOk && getComputedStyle(wrapper).display === 'block') splittable.add(wrapper)
    }

    for (const wrapper of wrappers) {
      if (!splittable.has(wrapper)) continue
      const segments: HTMLElement[][] = [[]]
      let hasBreak = false
      for (const child of Array.from(wrapper.children) as HTMLElement[]) {
        if (splitMode === 'hr' && child.tagName === 'HR') {
          hasBreak = true
          segments.push([child], [])
          continue
        }
        if (splitMode === 'h2' && (child.tagName === 'H2' || child.dataset.zfBreak)) {
          hasBreak = true
          segments.push([])
        }
        segments[segments.length - 1]!.push(child)
      }
      if (!hasBreak) continue

      const fragment = document.createDocumentFragment()
      for (const segment of segments) {
        const first = segment[0]
        if (!first) continue
        if (splitMode === 'hr' && first.tagName === 'HR') {
          fragment.appendChild(first)
          continue
        }
        const shell = wrapper.cloneNode(false) as HTMLElement
        if (splitMode === 'h2' && (first.tagName === 'H2' || first.dataset.zfBreak)) {
          shell.dataset.zfBreak = 'h2'
        }
        shell.append(...segment)
        fragment.appendChild(shell)
      }
      wrapper.replaceWith(fragment)
    }
  }, mode)
}
