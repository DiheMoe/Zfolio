import type { Page } from 'playwright-core'
import type { SplitMode } from '../domain/types.js'
import type { ElementRect } from './imaging.js'
import { splitOversizedBlocks } from './pagination/split-blocks.js'
import {
  splitOversizedCodeblocks,
  splitOversizedLists,
  splitOversizedTables,
} from './pagination/split-structured.js'

interface OversizedFlags {
  blocks: boolean
  codeblock: boolean
  list: boolean
  table: boolean
}

interface PaginationBudget {
  chromePage1: number
  chromeNext: number
  effectiveTarget: number
  maxBlockBudget: number
  oversized: OversizedFlags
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

      const oversized = {
        blocks: false,
        codeblock: false,
        list: false,
        table: false,
      }
      for (const child of Array.from(prose.children) as HTMLElement[]) {
        if (child.getBoundingClientRect().height <= maxBlockBudget) continue
        if (
          child.tagName === 'P' ||
          child.tagName === 'BLOCKQUOTE' ||
          child.classList.contains('zf-callout') ||
          (child.tagName === 'DETAILS' && child.classList.contains('zf-details'))
        ) {
          oversized.blocks = true
        } else if (child.classList.contains('zf-codeblock')) {
          oversized.codeblock = true
        } else if (child.tagName === 'UL' || child.tagName === 'OL') {
          oversized.list = true
        } else if (child.tagName === 'TABLE') {
          oversized.table = true
        }
      }

      return { chromePage1, chromeNext, effectiveTarget, maxBlockBudget, oversized }
    },
    { target: targetHeight, hardLimit: hardPageLimit },
  )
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

        if (splitMode === 'h2' && el.tagName === 'H2' && current.length > 0) {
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
  const budget = await measurePaginationBudget(page, pageHeight, maxPageHeight)
  if (!budget) {
    return { slices: [[]], truncated: false }
  }

  if (budget.oversized.blocks) {
    await splitOversizedBlocks(page, budget.maxBlockBudget)
  }
  if (budget.oversized.codeblock) {
    await splitOversizedCodeblocks(page, budget.maxBlockBudget)
  }
  if (budget.oversized.list) {
    await splitOversizedLists(page, budget.maxBlockBudget)
  }
  if (budget.oversized.table) {
    await splitOversizedTables(page, budget.maxBlockBudget)
  }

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
