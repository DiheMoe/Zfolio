import type { Page } from 'playwright-core'

// 注意：所有传给 page.evaluate 的回调均不声明具名内部函数，避免 tsx (esbuild keepNames) 注入 __name 辅助调用。

/**
 * 长 URL、哈希等不可断开的内容会把表格撑出页面，导致右侧的列被裁掉。
 * 先只放开含长串的单元格并让短单元格保持一行，仍然超宽时再放开整张表。
 */
export async function fitOverflowingTables(page: Page): Promise<void> {
  await page.evaluate(() => {
    const overflowing = Array.from(
      document.querySelectorAll<HTMLTableElement>('#zf-root .zf-prose table'),
    )
      .map((table) => {
        const parent = table.parentElement!
        const style = getComputedStyle(parent)
        const available =
          parent.clientWidth -
          (Number.parseFloat(style.paddingLeft) || 0) -
          (Number.parseFloat(style.paddingRight) || 0)
        return { table, available }
      })
      .filter(({ table, available }) => table.offsetWidth > available + 1)

    for (const { table } of overflowing) {
      for (const cell of Array.from(table.querySelectorAll<HTMLElement>('th, td'))) {
        const text = cell.textContent?.trim() ?? ''
        if (/[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]{20}/.test(text)) {
          cell.classList.add('zf-cell-break')
        } else if (text.length <= 8) {
          cell.classList.add('zf-cell-short')
        }
      }
    }
    for (const { table, available } of overflowing) {
      if (table.offsetWidth > available + 1) table.classList.add('zf-table-break')
    }
  })
}
