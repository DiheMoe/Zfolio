import type { Page } from 'playwright-core'
import type { MarkdownFeatures, PaletteDefinition } from '../domain/types.js'
import { ECHARTS_CLASS, MERMAID_CLASS } from '../markdown/parser.js'

const DEFAULT_FALLBACK_CHART_COLORS = [
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
] as const

export async function hydrateDiagrams(
  page: Page,
  features: MarkdownFeatures,
  palette: PaletteDefinition,
  accentColor: string,
): Promise<void> {
  if (features.mermaid) {
    await page.evaluate(
      async ({ selector, mermaidTheme }) => {
        const g = globalThis as unknown as {
          mermaid?: {
            initialize: (cfg: Record<string, unknown>) => void
            render: (id: string, src: string) => Promise<{ svg: string }>
          }
        }
        if (!g.mermaid) return
        g.mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          theme: mermaidTheme,
          fontFamily: 'sans-serif',
          flowchart: { htmlLabels: false, useMaxWidth: true, padding: 16 },
        })
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        await Promise.all(
          blocks.map(async (pre, idx) => {
            const id = `zf-mermaid-${idx}`
            const src = pre.textContent ?? ''
            try {
              const out = await g.mermaid!.render(id, src)
              const box = document.createElement('div')
              box.className = 'zf-mermaid-rendered'
              box.innerHTML = out.svg
              pre.replaceWith(box)
            } catch {
              // 语法错误时清理 Mermaid 可能挂载到 body 的临时节点，保留原始代码块降级。
              document.getElementById(id)?.remove()
              document.getElementById(`d${id}`)?.remove()
            }
          }),
        )
      },
      { selector: `pre.${MERMAID_CLASS}`, mermaidTheme: palette.mermaidTheme },
    )
  }

  if (features.echarts) {
    const chartColors =
      accentColor !== palette.tokens.accent
        ? [accentColor, ...DEFAULT_FALLBACK_CHART_COLORS]
        : palette.chartColors
          ? [...palette.chartColors]
          : [accentColor, ...DEFAULT_FALLBACK_CHART_COLORS]

    await page.evaluate(
      ({ selector, isDark, fg, colors }) => {
        const g = globalThis as unknown as {
          echarts?: {
            init: (
              el: HTMLElement,
              theme?: string,
              opts?: { renderer: 'svg'; width: number; height: number },
            ) => { setOption: (opt: Record<string, unknown>) => void; dispose: () => void }
          }
        }
        if (!g.echarts) return
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        for (const pre of blocks) {
          const raw = pre.textContent?.trim() ?? ''
          let container: HTMLDivElement | null = null
          let chart: { setOption: (opt: Record<string, unknown>) => void; dispose: () => void } | null =
            null
          try {
            const parsed: unknown = JSON.parse(raw)
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              continue
            }
            const option = parsed as Record<string, unknown>
            const figure = pre.parentElement
            const availableWidth = Math.max(
              160,
              Math.floor((figure?.clientWidth ?? 680) - 28),
            )
            const requestedHeight =
              typeof option._height === 'number' && option._height >= 160 && option._height <= 1200
                ? option._height
                : 340
            delete option._height

            container = document.createElement('div')
            container.className = 'zf-echarts-rendered'
            container.style.width = `${availableWidth}px`
            container.style.height = `${requestedHeight}px`
            pre.replaceWith(container)

            chart = g.echarts.init(container, isDark ? 'dark' : undefined, {
              renderer: 'svg',
              width: availableWidth,
              height: requestedHeight,
            })

            const mergedOption: Record<string, unknown> = {
              backgroundColor: 'transparent',
              color: colors,
              textStyle: { color: fg },
              ...option,
              animation: false,
            }
            if (isDark && !mergedOption.darkMode) {
              mergedOption.darkMode = true
            }
            chart.setOption(mergedOption)

            const hasGraphics = Boolean(
              container.querySelector(
                'svg g path, svg g rect, svg g circle, svg g ellipse, svg g line, svg g polyline, svg g polygon, svg g text, svg g image',
              ),
            )
            if (!hasGraphics) {
              chart.dispose()
              container.replaceWith(pre)
            }
          } catch {
            if (chart) {
              try {
                chart.dispose()
              } catch {
                // ignore
              }
            }
            if (container?.isConnected) {
              container.replaceWith(pre)
            }
          }
        }
      },
      {
        selector: `pre.${ECHARTS_CLASS}`,
        isDark: palette.isDark,
        fg: palette.tokens.fg,
        colors: chartColors,
      },
    )
  }
}
