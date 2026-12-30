import type { Page } from 'playwright-core'
import type { MarkdownFeatures, PaletteDefinition } from '../domain/types.js'
import { ECHARTS_CLASS, MERMAID_CLASS } from '../markdown/parser.js'
import {
  buildChartColors,
  buildEchartsTheme,
  buildMermaidTheme,
  type DiagramThemeInput,
} from './diagram-theme.js'

/** 读取页面实际使用的正文字体，并把任意 CSS 颜色写法的强调色解析为 #rrggbb。 */
async function resolvePageStyle(
  page: Page,
  accentColor: string,
  fallbackAccent: string,
): Promise<{ accent: string; fontFamily: string }> {
  return page.evaluate(
    ({ color, fallback }) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      // 无法识别的颜色会被忽略，此时保留主题自带的强调色。
      ctx.fillStyle = fallback
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const [r = 0, g = 0, b = 0, a = 255] = ctx.getImageData(0, 0, 1, 1).data
      const hex = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
      return {
        accent: a < 255 ? fallback : hex,
        fontFamily:
          getComputedStyle(document.documentElement).getPropertyValue('--zf-font-sans').trim() ||
          'sans-serif',
      }
    },
    { color: accentColor, fallback: fallbackAccent },
  )
}

export async function hydrateDiagrams(
  page: Page,
  features: MarkdownFeatures,
  palette: PaletteDefinition,
  accentColor: string,
): Promise<void> {
  const { accent, fontFamily } = await resolvePageStyle(page, accentColor, palette.tokens.accent)
  const chartColors =
    accentColor === palette.tokens.accent && palette.chartColors
      ? palette.chartColors
      : buildChartColors(accent)
  const themeInput: DiagramThemeInput = { palette, accent, chartColors, fontFamily }

  if (features.mermaid) {
    await page.evaluate(
      async ({ selector, themeVariables, themeCSS, fallbackTheme, font }) => {
        const g = globalThis as unknown as {
          mermaid?: {
            initialize: (cfg: Record<string, unknown>) => void
            render: (id: string, src: string) => Promise<{ svg: string }>
          }
        }
        if (!g.mermaid) return
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        for (const [idx, pre] of blocks.entries()) {
          const id = `zf-mermaid-${idx}`
          const src = pre.textContent ?? ''
          // 作者在 init 指令或 front matter 中自行指定主题时尊重其选择，不叠加页面配色。
          const frontMatter = /^\s*---[ \t]*\n([\s\S]*?)\n---/.exec(src)?.[1] ?? ''
          const ownTheme =
            /%%\{\s*init(?:ialize)?\s*:[^%]*\btheme/.test(src) || /\btheme(?:Variables)?\s*:/.test(frontMatter)
          g.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            suppressErrorRendering: true,
            fontFamily: font,
            flowchart: { htmlLabels: false, useMaxWidth: true, padding: 16 },
            ...(ownTheme
              ? { theme: fallbackTheme }
              : {
                  theme: 'base',
                  themeVariables,
                  themeCSS,
                }),
          })
          try {
            const out = await g.mermaid.render(id, src)
            const box = document.createElement('div')
            box.className = 'zf-mermaid-rendered'
            box.innerHTML = out.svg
            pre.replaceWith(box)
          } catch {
            // 语法错误时清理 Mermaid 可能挂载到 body 的临时节点，保留原始代码块降级。
            document.getElementById(id)?.remove()
            document.getElementById(`d${id}`)?.remove()
          }
        }
      },
      {
        selector: `pre.${MERMAID_CLASS}`,
        themeVariables: buildMermaidTheme(themeInput),
        // 连线标签用卡片底色完整遮住线条，默认的半透明色块会让线从文字后面透出来。
        themeCSS: `.edgeLabel rect, .edgeLabel .background { opacity: 1; fill: ${palette.tokens.surfaceMuted} !important; }`,
        fallbackTheme: palette.mermaidTheme,
        font: fontFamily,
      },
    )
  }

  if (features.echarts) {
    await page.evaluate(
      ({ selector, theme }) => {
        const g = globalThis as unknown as {
          echarts?: {
            init: (
              el: HTMLElement,
              theme?: string | Record<string, unknown>,
              opts?: { renderer: 'svg'; width: number; height: number },
            ) => {
              setOption: (opt: Record<string, unknown>, notMerge?: boolean) => void
              dispose: () => void
            }
          }
        }
        if (!g.echarts) return
        const blocks = Array.from(document.querySelectorAll<HTMLPreElement>(selector))
        for (const pre of blocks) {
          const raw = pre.textContent?.trim() ?? ''
          let container: HTMLDivElement | null = null
          let chart: ReturnType<NonNullable<typeof g.echarts>['init']> | null = null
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

            chart = g.echarts.init(container, theme, {
              renderer: 'svg',
              width: availableWidth,
              height: requestedHeight,
            })

            // ECharts 默认在四周固定留白 60px / 10%，坐标轴图会显得下方空一大截；未自定义时按内容收紧。
            let autoGrid: { left: number; right: number; top: number; bottom: number } | null = null
            let axisTextTop = 0
            const hasAxes = option.xAxis !== undefined || option.yAxis !== undefined
            if (hasAxes && option.grid === undefined) {
              const xAxis = [option.xAxis].flat()[0] as Record<string, unknown> | undefined
              const yAxis = [option.yAxis].flat()[0] as Record<string, unknown> | undefined
              const legend = [option.legend].flat()[0] as Record<string, unknown> | undefined
              const series = [option.series].flat() as (Record<string, unknown> | undefined)[]
              const legendAtBottom =
                legend !== undefined && (legend.bottom !== undefined || legend.top === 'bottom')
              const sideComponents =
                option.visualMap !== undefined ||
                option.timeline !== undefined ||
                legend?.orient === 'vertical'
              const xNameInline = ['middle', 'center'].includes(String(xAxis?.nameLocation))
              const needsRightRoom =
                (xAxis?.name && !xNameInline) ||
                series.some((item) => item?.markLine !== undefined || item?.endLabel !== undefined)
              // 数值轴的末位刻度以坐标轴端点居中，一半文字会伸到绘图区外。
              const lastLabelOverhangs =
                (xAxis?.type !== undefined && xAxis.type !== 'category') || xAxis?.boundaryGap === false
              const hasTopRow = option.title !== undefined || (legend !== undefined && !legendAtBottom)
              if (!sideComponents) {
                autoGrid = {
                  left:
                    yAxis?.name && ['middle', 'center'].includes(String(yAxis.nameLocation))
                      ? 36
                      : xAxis?.boundaryGap === false
                        ? 24
                        : 6,
                  right: needsRightRoom ? 60 : lastLabelOverhangs ? 40 : 16,
                  top: (hasTopRow ? 56 : 20) + (yAxis?.name ? 18 : 0),
                  bottom:
                    option.dataZoom !== undefined
                      ? 60
                      : legendAtBottom || (xAxis?.name && xNameInline)
                        ? 40
                        : 8,
                }
                option.grid = { containLabel: true, ...autoGrid }
                axisTextTop = autoGrid.top - (yAxis?.name ? 30 : 8)
              }
            }

            // 雷达图默认撑满画布，顶部的指标名会与标题、图例重叠；作者未指定位置时让出它们实际占用的高度。
            const radars = [option.radar].flat() as (Record<string, unknown> | undefined)[]
            const radar = radars.length === 1 ? radars[0] : undefined
            const legends = [option.legend ?? []].flat() as Record<string, unknown>[]
            if (
              radar &&
              radar.center === undefined &&
              radar.radius === undefined &&
              (option.title !== undefined || legends.length > 0)
            ) {
              // 先把雷达图收成中心一点再画一次，剩下的文字就是标题和图例，换行、字号和位置都以实测为准。
              chart.setOption({
                ...option,
                legend: legends.filter((item) => item.orient !== 'vertical'),
                radar: { ...radar, radius: 0, axisName: { show: false } },
                animation: false,
              })
              const frame = container.getBoundingClientRect()
              const middle = frame.height / 2
              let top = 0
              let bottom = frame.height - 4
              for (const text of container.querySelectorAll('svg text')) {
                const box = text.getBoundingClientRect()
                if (box.height === 0) continue
                if (box.bottom - frame.top < middle - 24) top = Math.max(top, box.bottom - frame.top + 8)
                if (box.top - frame.top > middle + 24) bottom = Math.min(bottom, box.top - frame.top - 8)
              }
              if (top > 0) {
                const axisName = radar.axisName as { fontSize?: unknown } | undefined
                const nameHeight = (Number(axisName?.fontSize) || 12) * 1.35
                const nameRoom = (Number(radar.axisNameGap ?? 15) || 0) + nameHeight
                const radius = Math.min(
                  Math.min(frame.width, frame.height) * 0.375,
                  Math.max(40, (bottom - top) / 2 - nameRoom),
                )
                option.radar = { ...radar, center: ['50%', (top + bottom) / 2], radius }
              }
            }
            chart.setOption({ ...option, animation: false }, true)

            // containLabel 不计入首末标签和轴名称伸出绘图区的部分，其宽度又取决于内容与字体；实测超出画布时再补足边距。
            if (autoGrid) {
              const frame = container.getBoundingClientRect()
              let overLeft = 0
              let overRight = 0
              for (const text of container.querySelectorAll('svg text')) {
                const box = text.getBoundingClientRect()
                const middle = (box.top + box.bottom) / 2 - frame.top
                // 只看坐标轴区域，标题和图例的宽度与绘图区边距无关。
                if (middle < axisTextTop || middle > frame.height - autoGrid.bottom) continue
                overLeft = Math.max(overLeft, frame.left - box.left)
                overRight = Math.max(overRight, box.right - frame.right)
              }
              if (overLeft > 0 || overRight > 0) {
                const maxExtra = frame.width / 4
                chart.setOption({
                  grid: {
                    left: autoGrid.left + (overLeft > 0 ? Math.min(maxExtra, Math.ceil(overLeft) + 4) : 0),
                    right: autoGrid.right + (overRight > 0 ? Math.min(maxExtra, Math.ceil(overRight) + 4) : 0),
                  },
                })
              }
            }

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
      { selector: `pre.${ECHARTS_CLASS}`, theme: buildEchartsTheme(themeInput) },
    )
  }
}
