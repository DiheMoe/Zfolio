import type { Page } from 'playwright-core'

// 注意：所有传给 page.evaluate 的回调均不声明具名内部函数，避免 tsx (esbuild keepNames) 注入 __name 辅助调用。

export async function splitOversizedCodeblocks(
  page: Page,
  scope: string,
  maxBlockBudget: number,
): Promise<void> {
  await page.evaluate(({ scopeSelector, budget }) => {
    const parent = document.querySelector<HTMLElement>(scopeSelector)
    if (!parent) return

    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

    for (const child of Array.from(parent.children) as HTMLElement[]) {
      if (!child.classList.contains('zf-codeblock')) continue
      if (child.getBoundingClientRect().height <= budget) continue

      const preEl = child.querySelector<HTMLElement>('pre')
      const codeEl = preEl?.querySelector<HTMLElement>('code')
      if (!preEl || !codeEl) continue

      const lines = Array.from(codeEl.children).filter((n) =>
        n.classList.contains('line'),
      ) as HTMLElement[]
      if (lines.length === 0) continue

      const barEl = child.querySelector<HTMLElement>('.zf-codeblock-bar')
      const barHeight = barEl ? barEl.getBoundingClientRect().height : 0
      const preStyle = getComputedStyle(preEl)
      const prePadY =
        (Number.parseFloat(preStyle.paddingTop) || 0) +
        (Number.parseFloat(preStyle.paddingBottom) || 0)
      const fontSizePx = Number.parseFloat(preStyle.fontSize) || 13.6
      const parsedLineHeight = Number.parseFloat(preStyle.lineHeight)
      const lineAdvance = Math.max(
        14,
        Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSizePx * 1.55,
      )
      const contentBudget = Math.max(lineAdvance * 2, budget - barHeight - prePadY - 12)

      const lineRects = lines.map((line) => line.getBoundingClientRect())
      const normalizedLines: { el: HTMLElement; height: number }[] = []

      for (let k = 0; k < lines.length; k++) {
        const lineEl = lines[k]!
        const rect = lineRects[k]!
        let measuredH =
          rect.height > 0
            ? Math.max(
                lineAdvance,
                Math.ceil(Math.max(1, rect.height - 2) / lineAdvance) * lineAdvance,
              )
            : lineAdvance
        if (k + 1 < lines.length) {
          const nextRect = lineRects[k + 1]!
          if (rect.height > 0 && nextRect.height > 0 && nextRect.top > rect.top) {
            measuredH = Math.max(measuredH, nextRect.top - rect.top)
          }
        }

        if (measuredH > contentBudget) {
          const styledPieces: {
            graphemes: string[]
            style: string | null
            className: string | null
          }[] = []
          let totalGraphemes = 0

          for (const node of Array.from(lineEl.childNodes)) {
            const text = node.textContent ?? ''
            if (!text) continue
            const graphemes = Array.from(segmenter.segment(text), (s) => s.segment)
            if (graphemes.length === 0) continue
            totalGraphemes += graphemes.length
            if (node.nodeType === 1) {
              const tokenEl = node as HTMLElement
              styledPieces.push({
                graphemes,
                style: tokenEl.getAttribute('style'),
                className: tokenEl.getAttribute('class'),
              })
            } else {
              styledPieces.push({ graphemes, style: null, className: null })
            }
          }

          const subCount = Math.max(2, Math.ceil(measuredH / contentBudget))
          if (totalGraphemes >= subCount) {
            const graphemesPerSub = Math.max(1, Math.ceil(totalGraphemes / subCount))
            const subHeight = measuredH / subCount
            // 增删/高亮底色延续到每一段，行号只标在第一段。
            const lineNumber = lineEl.getAttribute('data-line')
            let currentSub = document.createElement('span')
            currentSub.className = lineEl.className
            if (lineNumber !== null) currentSub.setAttribute('data-line', lineNumber)
            let currentSubCount = 0

            for (const piece of styledPieces) {
              let pieceOffset = 0
              while (pieceOffset < piece.graphemes.length) {
                const spaceLeft = graphemesPerSub - currentSubCount
                const take = Math.min(spaceLeft, piece.graphemes.length - pieceOffset)
                const sliceText = piece.graphemes.slice(pieceOffset, pieceOffset + take).join('')
                if (piece.style !== null || piece.className !== null) {
                  const styledSpan = document.createElement('span')
                  if (piece.style !== null) styledSpan.setAttribute('style', piece.style)
                  if (piece.className !== null) styledSpan.setAttribute('class', piece.className)
                  styledSpan.textContent = sliceText
                  currentSub.appendChild(styledSpan)
                } else {
                  currentSub.appendChild(document.createTextNode(sliceText))
                }
                pieceOffset += take
                currentSubCount += take
                if (currentSubCount >= graphemesPerSub) {
                  normalizedLines.push({ el: currentSub, height: subHeight })
                  currentSub = document.createElement('span')
                  currentSub.className = lineEl.className
                  currentSubCount = 0
                }
              }
            }
            if (currentSubCount > 0) {
              normalizedLines.push({ el: currentSub, height: subHeight })
            }
            continue
          }
        }

        normalizedLines.push({ el: lineEl, height: measuredH })
      }

      const lineChunks: HTMLElement[][] = []
      let currentLines: HTMLElement[] = []
      let currentCodeHeight = 0

      for (const item of normalizedLines) {
        if (currentLines.length > 0 && currentCodeHeight + item.height > contentBudget) {
          lineChunks.push(currentLines)
          currentLines = []
          currentCodeHeight = 0
        }
        currentLines.push(item.el)
        currentCodeHeight += item.height
      }
      if (currentLines.length > 0) {
        lineChunks.push(currentLines)
      }

      if (lineChunks.length <= 1) continue

      const totalChunks = lineChunks.length
      const langEl = barEl?.querySelector<HTMLElement>('.zf-codeblock-lang')
      const baseLangLabel = langEl?.textContent?.trim() ?? ''
      const fragment = document.createDocumentFragment()

      for (let c = 0; c < totalChunks; c++) {
        const clone = child.cloneNode(true) as HTMLElement
        const cloneCode = clone.querySelector<HTMLElement>('pre > code')
        if (!cloneCode) continue
        cloneCode.replaceChildren()
        const sliceLines = lineChunks[c]!
        for (let j = 0; j < sliceLines.length; j++) {
          if (j > 0) cloneCode.appendChild(document.createTextNode('\n'))
          cloneCode.appendChild(sliceLines[j]!)
        }
        const cloneLang = clone.querySelector<HTMLElement>('.zf-codeblock-lang')
        if (cloneLang && baseLangLabel) {
          cloneLang.textContent = `${baseLangLabel} (${c + 1}/${totalChunks})`
        }
        fragment.appendChild(clone)
      }
      child.replaceWith(fragment)
    }
  }, { scopeSelector: scope, budget: maxBlockBudget })
}

export async function splitOversizedLists(
  page: Page,
  scope: string,
  maxBlockBudget: number,
): Promise<void> {
  await page.evaluate(({ scopeSelector, budget }) => {
    const parent = document.querySelector<HTMLElement>(scopeSelector)
    if (!parent) return

    for (const child of Array.from(parent.children) as HTMLElement[]) {
      if (child.tagName !== 'UL' && child.tagName !== 'OL') continue
      if (child.getBoundingClientRect().height <= budget) continue

      const items = Array.from(child.children).filter((n) => n.tagName === 'LI') as HTMLElement[]
      if (items.length <= 1) continue

      const itemChunks: HTMLElement[][] = []
      let currentItems: HTMLElement[] = []
      let currentListHeight = 0

      for (const li of items) {
        const liRect = li.getBoundingClientRect()
        const liStyle = getComputedStyle(li)
        const liMargin = Math.max(
          Number.parseFloat(liStyle.marginTop) || 0,
          Number.parseFloat(liStyle.marginBottom) || 0,
        )
        const liHeight = liRect.height + liMargin
        if (currentItems.length > 0 && currentListHeight + liHeight > budget) {
          itemChunks.push(currentItems)
          currentItems = []
          currentListHeight = 0
        }
        currentItems.push(li)
        currentListHeight += liHeight
      }
      if (currentItems.length > 0) {
        itemChunks.push(currentItems)
      }

      if (itemChunks.length <= 1) continue

      const fragment = document.createDocumentFragment()
      let olStart = Number.parseInt(child.getAttribute('start') || '1', 10)
      if (!Number.isFinite(olStart)) olStart = 1

      for (const chunkItems of itemChunks) {
        const clone = child.cloneNode(false) as HTMLElement
        if (child.tagName === 'OL') {
          clone.setAttribute('start', String(olStart))
          olStart += chunkItems.length
        }
        for (const li of chunkItems) {
          clone.appendChild(li)
        }
        fragment.appendChild(clone)
      }
      child.replaceWith(fragment)
    }
  }, { scopeSelector: scope, budget: maxBlockBudget })
}

export async function splitOversizedTables(
  page: Page,
  scope: string,
  maxBlockBudget: number,
): Promise<void> {
  await page.evaluate(({ scopeSelector, budget }) => {
    const parent = document.querySelector<HTMLElement>(scopeSelector)
    if (!parent) return

    for (const child of Array.from(parent.children) as HTMLElement[]) {
      if (child.tagName !== 'TABLE') continue
      if (child.getBoundingClientRect().height <= budget) continue

      const colgroup = Array.from(child.children).find((n) => n.tagName === 'COLGROUP')
      const thead = Array.from(child.children).find((n) => n.tagName === 'THEAD') as
        | HTMLElement
        | undefined
      const tbody = Array.from(child.children).find((n) => n.tagName === 'TBODY') as
        | HTMLElement
        | undefined
      const tfoot = Array.from(child.children).find((n) => n.tagName === 'TFOOT') as
        | HTMLElement
        | undefined
      const rowContainer = tbody ?? child
      const rows = Array.from(rowContainer.children).filter(
        (n) => n.tagName === 'TR',
      ) as HTMLElement[]
      if (rows.length <= 1) continue

      const theadHeight = thead ? thead.getBoundingClientRect().height : 0
      const rowBudget = Math.max(120, budget - theadHeight - 12)
      const rowChunks: HTMLElement[][] = []
      let currentRows: HTMLElement[] = []
      let currentTableHeight = 0

      for (const tr of rows) {
        const trHeight = tr.getBoundingClientRect().height
        if (currentRows.length > 0 && currentTableHeight + trHeight > rowBudget) {
          rowChunks.push(currentRows)
          currentRows = []
          currentTableHeight = 0
        }
        currentRows.push(tr)
        currentTableHeight += trHeight
      }
      if (currentRows.length > 0) {
        rowChunks.push(currentRows)
      }

      if (rowChunks.length <= 1) continue

      const fragment = document.createDocumentFragment()
      for (let c = 0; c < rowChunks.length; c++) {
        const cloneTable = child.cloneNode(false) as HTMLElement
        if (colgroup) cloneTable.appendChild(colgroup.cloneNode(true))
        if (thead) cloneTable.appendChild(thead.cloneNode(true))
        const cloneBody = tbody
          ? (tbody.cloneNode(false) as HTMLElement)
          : document.createElement('tbody')
        for (const tr of rowChunks[c]!) {
          cloneBody.appendChild(tr)
        }
        cloneTable.appendChild(cloneBody)
        if (tfoot && c === rowChunks.length - 1) {
          cloneTable.appendChild(tfoot)
        }
        fragment.appendChild(cloneTable)
      }
      child.replaceWith(fragment)
    }
  }, { scopeSelector: scope, budget: maxBlockBudget })
}
