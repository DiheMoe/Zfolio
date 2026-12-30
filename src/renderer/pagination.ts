import type { Page } from 'playwright-core'
import type { SplitMode } from '../domain/types.js'
import type { ElementRect } from './imaging.js'
import {
  splitHtmlBlocksAtBreaks,
  splitOversizedContainers,
  splitOversizedParagraphs,
  type OversizedContainer,
} from './pagination/split-blocks.js'
import {
  splitOversizedCodeblocks,
  splitOversizedLists,
  splitOversizedTables,
} from './pagination/split-structured.js'

const PROSE_SELECTOR = '#zf-root .zf-prose'

interface PaginationBudget {
  chromePage1: number
  chromeNext: number
  effectiveTarget: number
  maxBlockBudget: number
}

interface ScopePlan {
  paragraph: boolean
  codeblock: boolean
  list: boolean
  table: boolean
  containers: OversizedContainer[]
}

// 注意：所有传给 page.evaluate 的回调均不声明具名内部函数，避免 tsx (esbuild keepNames) 注入 __name 辅助调用。

async function measurePaginationBudget(
  page: Page,
  targetHeight: number,
  hardPageLimit: number,
): Promise<PaginationBudget | null> {
  return page.evaluate(
    ({ target, hardLimit }) => {
      const root = document.getElementById('zf-root')
      const prose = root?.querySelector<HTMLElement>('.zf-prose')
      if (!root || !prose) return null

      const indicators = Array.from(root.querySelectorAll<HTMLElement>('.zf-page-indicator'))
      const prevIndicators = indicators.map((el) => el.textContent ?? '')
      for (const el of indicators) {
        if (!el.textContent) el.textContent = '99 / 99'
      }

      const rootRect = root.getBoundingClientRect()
      const proseRect = prose.getBoundingClientRect()
      const headerEl = root.querySelector<HTMLElement>('.zf-header')
      const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0
      const baseChrome = Math.max(0, rootRect.height - proseRect.height)

      for (let i = 0; i < indicators.length; i++) {
        indicators[i]!.textContent = prevIndicators[i]!
      }

      const chromePage1 = baseChrome
      const chromeNext = Math.max(0, baseChrome - headerHeight)
      const effectiveTarget = Math.min(target, hardLimit)
      const maxBlockBudget = Math.max(
        240,
        Math.min(effectiveTarget - chromePage1 - 96, hardLimit - chromePage1 - 96),
      )

      return { chromePage1, chromeNext, effectiveTarget, maxBlockBudget }
    },
    { target: targetHeight, hardLimit: hardPageLimit },
  )
}

/** 找出作用域内超出预算的子块，并给需要递归处理的容器打上 data-zf-scope 标记。 */
async function planScope(
  page: Page,
  scope: string,
  maxBlockBudget: number,
  firstId: number,
): Promise<ScopePlan> {
  return page.evaluate(
    ({ scopeSelector, budget, nextId }) => {
      const plan = {
        paragraph: false,
        codeblock: false,
        list: false,
        table: false,
        containers: [] as { id: number; innerBudget: number }[],
      }
      const parent = document.querySelector<HTMLElement>(scopeSelector)
      if (!parent) return plan

      for (const child of Array.from(parent.children) as HTMLElement[]) {
        const height = child.getBoundingClientRect().height
        if (height <= budget) continue

        if (child.matches('p, dt, dd, .zf-html-text')) {
          plan.paragraph = true
        } else if (child.classList.contains('zf-codeblock')) {
          plan.codeblock = true
        } else if (child.tagName === 'UL' || child.tagName === 'OL') {
          plan.list = true
        } else if (child.tagName === 'TABLE') {
          plan.table = true
        } else {
          let body: HTMLElement | null = null
          if (child.matches('.zf-callout, details.zf-details')) {
            body = child.querySelector<HTMLElement>(
              ':scope > .zf-callout-body, :scope > .zf-details-body',
            )
          } else if (child.matches('blockquote, dl, .zf-html-block')) {
            body = child
          }
          if (!body) continue

          const style = getComputedStyle(body)
          const chrome =
            height -
            body.getBoundingClientRect().height +
            (Number.parseFloat(style.paddingTop) || 0) +
            (Number.parseFloat(style.paddingBottom) || 0) +
            (Number.parseFloat(style.borderTopWidth) || 0) +
            (Number.parseFloat(style.borderBottomWidth) || 0)
          const id = nextId + plan.containers.length
          body.dataset.zfScope = String(id)
          plan.containers.push({ id, innerBudget: Math.max(180, budget - chrome - 8) })
        }
      }
      return plan
    },
    { scopeSelector: scope, budget: maxBlockBudget, nextId: firstId },
  )
}

async function splitOversizedContent(page: Page, maxBlockBudget: number): Promise<void> {
  let nextId = 1
  const splitScope = async (scope: string, budget: number): Promise<void> => {
    const plan = await planScope(page, scope, budget, nextId)
    nextId += plan.containers.length
    // 先把容器内部的内容拆到预算以内，再对容器自身分段。
    for (const { id, innerBudget } of plan.containers) {
      await splitScope(`[data-zf-scope="${id}"]`, innerBudget)
    }
    if (plan.containers.length > 0) await splitOversizedContainers(page, plan.containers)
    if (plan.paragraph) await splitOversizedParagraphs(page, scope, budget)
    if (plan.codeblock) await splitOversizedCodeblocks(page, scope, budget)
    if (plan.list) await splitOversizedLists(page, scope, budget)
    if (plan.table) await splitOversizedTables(page, scope, budget)
  }
  await splitScope(PROSE_SELECTOR, maxBlockBudget)
}

async function packPageSlices(
  page: Page,
  effectiveTarget: number,
  mode: SplitMode,
  limit: number,
  chromePage1: number,
  chromeNext: number,
): Promise<{ slices: number[][]; truncated: boolean }> {
  return page.evaluate(
    ({ target, splitMode, maxLimit, c1, cNext }) => {
      const prose = document.querySelector<HTMLElement>('#zf-root .zf-prose')
      if (!prose) return { slices: [[]], truncated: false }

      const children = Array.from(prose.children) as HTMLElement[]
      if (children.length === 0) return { slices: [[]], truncated: false }

      const blockHeights = children.map((el) => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        const mt = Number.parseFloat(style.marginTop) || 0
        const mb = Number.parseFloat(style.marginBottom) || 0
        return rect.height + Math.max(mt, mb)
      })

      const slices: number[][] = []
      let current: number[] = []
      let currentHeight = 0

      for (let i = 0; i < children.length; i++) {
        const el = children[i]!
        const h = blockHeights[i] ?? 0

        if (splitMode === 'hr' && el.tagName === 'HR') {
          if (current.length > 0) {
            slices.push(current)
            current = []
            currentHeight = 0
          }
          continue
        }

        if (
          splitMode === 'h2' &&
          (el.tagName === 'H2' || el.dataset.zfBreak === 'h2') &&
          current.length > 0
        ) {
          slices.push(current)
          current = []
          currentHeight = 0
        }

        const chrome = slices.length === 0 ? c1 : cNext
        const budget = Math.max(240, target - chrome)
        const heading = /^H[1-6]$/.test(el.tagName)
        const nextHeight = heading && i + 1 < children.length ? (blockHeights[i + 1] ?? 0) : 0
        const projected = currentHeight + h + (heading ? Math.min(nextHeight, budget * 0.45) : 0)

        if (current.length > 0 && projected > budget) {
          slices.push(current)
          current = []
          currentHeight = 0
        }

        current.push(i)
        currentHeight += h
      }
      if (current.length > 0) {
        slices.push(current)
      }

      if (slices.length > maxLimit) {
        return { slices: slices.slice(0, maxLimit), truncated: true }
      }
      return { slices, truncated: false }
    },
    { target: effectiveTarget, splitMode: mode, maxLimit: limit, c1: chromePage1, cNext: chromeNext },
  )
}

export async function computePageSlices(
  page: Page,
  pageHeight: number,
  splitBy: SplitMode,
  maxPages: number,
  maxPageHeight: number,
): Promise<{ slices: number[][]; truncated: boolean }> {
  if (splitBy === 'h2' || splitBy === 'hr') {
    await splitHtmlBlocksAtBreaks(page, splitBy)
  }
  const budget = await measurePaginationBudget(page, pageHeight, maxPageHeight)
  if (!budget) {
    return { slices: [[]], truncated: false }
  }

  await splitOversizedContent(page, budget.maxBlockBudget)

  return packPageSlices(
    page,
    budget.effectiveTarget,
    splitBy,
    maxPages,
    budget.chromePage1,
    budget.chromeNext,
  )
}

export async function showPageSlice(
  page: Page,
  visibleIndices: number[],
  currentNum: number,
  totalNum: number,
): Promise<ElementRect | null> {
  return page.evaluate(
    ({ indices, pageNum, total }) => {
      const root = document.getElementById('zf-root')
      const prose = root?.querySelector<HTMLElement>('.zf-prose')
      if (!root || !prose) return null

      const visibleSet = new Set(indices)
      const firstVisible = indices[0]
      const lastVisible = indices[indices.length - 1]
      const children = Array.from(prose.children) as HTMLElement[]
      for (let i = 0; i < children.length; i++) {
        const child = children[i]!
        child.classList.remove('zf-page-first', 'zf-page-last')
        if (visibleSet.has(i)) {
          child.style.removeProperty('display')
          if (i === firstVisible) child.classList.add('zf-page-first')
          if (i === lastVisible) child.classList.add('zf-page-last')
        } else {
          child.style.display = 'none'
        }
      }

      const header = root.querySelector<HTMLElement>('.zf-header')
      if (header) {
        if (pageNum === 1) header.style.removeProperty('display')
        else header.style.display = 'none'
      }

      const indicators = root.querySelectorAll<HTMLElement>('.zf-page-indicator')
      for (const el of indicators) {
        el.textContent = `${pageNum} / ${total}`
      }

      const box = root.getBoundingClientRect()
      return {
        x: box.x,
        y: box.y,
        width: Math.round(box.width),
        height: Math.round(box.height),
      }
    },
    { indices: visibleIndices, pageNum: currentNum, total: totalNum },
  )
}
