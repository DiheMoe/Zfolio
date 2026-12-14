import type { Page } from 'playwright-core'

// 注意：所有传给 page.evaluate 的回调均不声明具名内部函数，避免 tsx (esbuild keepNames) 注入 __name 辅助调用。

export async function splitOversizedBlocks(page: Page, maxBlockBudget: number): Promise<void> {
  await page.evaluate((budget) => {
    const prose = document.querySelector<HTMLElement>('#zf-root .zf-prose')
    if (!prose) return

    interface ContainerEntry {
      shell: HTMLElement
      body: HTMLElement
      kind: 'blockquote' | 'callout' | 'details'
      innerBudget: number
    }

    const containers: ContainerEntry[] = []
    const paragraphTargets: { parent: HTMLElement; p: HTMLElement; maxH: number }[] = []

    for (const child of Array.from(prose.children) as HTMLElement[]) {
      if (child.getBoundingClientRect().height <= budget) continue

      if (child.tagName === 'P') {
        paragraphTargets.push({ parent: prose, p: child, maxH: budget })
        continue
      }

      let body: HTMLElement | null = null
      let kind: 'blockquote' | 'callout' | 'details' | null = null
      if (child.tagName === 'BLOCKQUOTE') {
        body = child
        kind = 'blockquote'
      } else if (child.classList.contains('zf-callout')) {
        body = child.querySelector<HTMLElement>(':scope > .zf-callout-body')
        kind = 'callout'
      } else if (child.tagName === 'DETAILS' && child.classList.contains('zf-details')) {
        body = child.querySelector<HTMLElement>(':scope > .zf-details-body')
        kind = 'details'
      }
      if (!body || !kind) continue

      const containerChrome = Math.max(
        0,
        child.getBoundingClientRect().height - body.getBoundingClientRect().height,
      )
      const bodyStyle = getComputedStyle(body)
      const bodyPadY =
        (Number.parseFloat(bodyStyle.paddingTop) || 0) +
        (Number.parseFloat(bodyStyle.paddingBottom) || 0)
      const innerBudget = Math.max(180, budget - containerChrome - bodyPadY - 8)

      containers.push({ shell: child, body, kind, innerBudget })
      for (const inner of Array.from(body.children) as HTMLElement[]) {
        if (inner.tagName === 'P' && inner.getBoundingClientRect().height > innerBudget) {
          paragraphTargets.push({ parent: body, p: inner, maxH: innerBudget })
        }
      }
    }

    if (paragraphTargets.length > 0) {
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

      for (const target of paragraphTargets) {
        const pTokens: Node[] = []
        for (const node of Array.from(target.p.childNodes)) {
          let rawText = ''
          let wrapper: HTMLElement | null = null

          if (node.nodeType === 3) {
            rawText = node.textContent ?? ''
          } else if (node.nodeType === 1) {
            const el = node as HTMLElement
            if (
              inlineSplitTags.has(el.tagName) &&
              el.getBoundingClientRect().height > target.maxH &&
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

        const probe = target.p.cloneNode(false) as HTMLElement
        target.parent.insertBefore(probe, target.p)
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
            if (probe.getBoundingClientRect().height <= target.maxH) {
              best = mid
              lo = mid + 1
            } else {
              hi = mid - 1
            }
          }
          const chunkP = target.p.cloneNode(false) as HTMLElement
          for (let t = offset; t < offset + best; t++) {
            chunkP.appendChild(pTokens[t]!)
          }
          pFrag.appendChild(chunkP)
          offset += best
        }

        probe.remove()
        if (pFrag.childNodes.length > 1) {
          target.p.replaceWith(pFrag)
        }
      }
    }

    for (const { shell, body, kind, innerBudget } of containers) {
      const innerBlocks = Array.from(body.children) as HTMLElement[]
      if (innerBlocks.length <= 1) continue

      const blockChunks: HTMLElement[][] = []
      let currentGroup: HTMLElement[] = []
      let currentGroupH = 0

      for (const blk of innerBlocks) {
        const blkRect = blk.getBoundingClientRect()
        const blkStyle = getComputedStyle(blk)
        const blkMargin = Math.max(
          Number.parseFloat(blkStyle.marginTop) || 0,
          Number.parseFloat(blkStyle.marginBottom) || 0,
        )
        const blkH = blkRect.height + blkMargin
        if (currentGroup.length > 0 && currentGroupH + blkH > innerBudget) {
          blockChunks.push(currentGroup)
          currentGroup = []
          currentGroupH = 0
        }
        currentGroup.push(blk)
        currentGroupH += blkH
      }
      if (currentGroup.length > 0) {
        blockChunks.push(currentGroup)
      }

      if (blockChunks.length <= 1) continue

      const fragment = document.createDocumentFragment()
      const headerNode =
        kind === 'callout'
          ? shell.querySelector<HTMLElement>(':scope > .zf-callout-title')
          : kind === 'details'
            ? shell.querySelector<HTMLElement>(':scope > .zf-details-summary')
            : null

      for (let c = 0; c < blockChunks.length; c++) {
        const cloneShell = shell.cloneNode(false) as HTMLElement
        if (kind === 'blockquote') {
          for (const blk of blockChunks[c]!) {
            cloneShell.appendChild(blk)
          }
        } else {
          if (c === 0 && headerNode) {
            cloneShell.appendChild(headerNode.cloneNode(true))
          }
          const cloneBody = body.cloneNode(false) as HTMLElement
          for (const blk of blockChunks[c]!) {
            cloneBody.appendChild(blk)
          }
          cloneShell.appendChild(cloneBody)
        }
        fragment.appendChild(cloneShell)
      }
      shell.replaceWith(fragment)
    }
  }, maxBlockBudget)
}
