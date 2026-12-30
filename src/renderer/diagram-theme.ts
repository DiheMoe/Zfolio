import type { PaletteDefinition } from '../domain/types.js'

type Rgb = readonly [number, number, number]

function parseHex(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1, 7), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** 按比例混合两个 #rrggbb 颜色；ratio 为 top 所占比重。 */
export function mixHex(top: string, base: string, ratio: number): string {
  const a = parseHex(top)
  const b = parseHex(base)
  return `#${a
    .map((channel, i) => Math.round(channel * ratio + b[i]! * (1 - ratio)))
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`
}

function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((channel) => {
    const c = channel / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 对比度，范围 1 到 21。 */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

/** 在候选色中选出与底色对比最强的文字颜色。 */
function readableOn(background: string, candidates: readonly string[]): string {
  return candidates.reduce((best, color) =>
    contrastRatio(color, background) > contrastRatio(best, background) ? color : best,
  )
}

const FALLBACK_CHART_COLORS = ['#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'] as const
const SIMILAR_COLOR_DISTANCE = 100

/** 以强调色打头生成图表色板；与强调色相近的颜色排到最后，避免前两个系列难以分辨。 */
export function buildChartColors(accent: string): string[] {
  const base = parseHex(accent)
  const isSimilar = (color: string) =>
    Math.hypot(...parseHex(color).map((channel, i) => channel - base[i]!)) < SIMILAR_COLOR_DISTANCE
  return [
    accent,
    ...FALLBACK_CHART_COLORS.filter((color) => !isSimilar(color)),
    ...FALLBACK_CHART_COLORS.filter(isSimilar),
  ]
}

const NOTE_COLOR = '#f59e0b'
const DANGER_COLOR = '#ef4444'
const MERMAID_SCALE_SIZE = 12

export interface DiagramThemeInput {
  palette: PaletteDefinition
  /** 已解析为 #rrggbb 的强调色。 */
  accent: string
  chartColors: readonly string[]
  fontFamily: string
}

export function buildMermaidTheme(input: DiagramThemeInput): Record<string, unknown> {
  const { palette, accent, chartColors, fontFamily } = input
  const { fg, muted, border, borderStrong, surface, surfaceMuted, link } = palette.tokens
  const tint = palette.isDark ? 0.2 : 0.1
  // 荧光黄这类强调色在浅底上看不清，描边时退回主题的深色边框。
  const stroke = contrastRatio(accent, surfaceMuted) >= 2 ? accent : borderStrong
  const nodeFill = mixHex(accent, surface, tint)
  const nodeBorder = mixHex(stroke, surface, 0.7)
  const plainFill = mixHex(muted, surface, 0.12)
  const noteFill = mixHex(NOTE_COLOR, surface, palette.isDark ? 0.22 : 0.14)
  const noteBorder = mixHex(NOTE_COLOR, surface, 0.6)

  const scale: Record<string, string> = {}
  for (let i = 0; i < MERMAID_SCALE_SIZE; i++) {
    const base = chartColors[i % chartColors.length]!
    const color = mixHex(base, surface, 0.42)
    const strong = mixHex(base, surface, 0.8)
    scale[`pie${i + 1}`] = color
    scale[`cScale${i}`] = color
    scale[`cScaleLabel${i}`] = fg
    scale[`cScaleInv${i}`] = fg
    scale[`cScalePeer${i}`] = mixHex(base, surface, 0.7)
    if (i < 8) {
      scale[`git${i}`] = strong
      scale[`gitBranchLabel${i}`] = readableOn(strong, [fg, surface])
      scale[`fillType${i}`] = color
    }
  }

  return {
    darkMode: palette.isDark,
    fontFamily,
    background: surfaceMuted,
    primaryColor: nodeFill,
    primaryTextColor: fg,
    primaryBorderColor: nodeBorder,
    secondaryColor: plainFill,
    secondaryTextColor: fg,
    secondaryBorderColor: border,
    tertiaryColor: surface,
    tertiaryTextColor: fg,
    tertiaryBorderColor: border,
    textColor: fg,
    titleColor: fg,
    lineColor: muted,
    arrowheadColor: muted,
    mainBkg: nodeFill,
    nodeBorder,
    nodeTextColor: fg,
    clusterBkg: mixHex(accent, surfaceMuted, 0.04),
    clusterBorder: border,
    // 与图表卡片同底色，标签处的连线才会干净断开。
    edgeLabelBackground: surfaceMuted,
    labelColor: fg,
    noteBkgColor: noteFill,
    noteTextColor: fg,
    noteBorderColor: noteBorder,
    actorBkg: nodeFill,
    actorBorder: nodeBorder,
    actorTextColor: fg,
    actorLineColor: muted,
    signalColor: fg,
    signalTextColor: fg,
    labelBoxBkgColor: plainFill,
    labelBoxBorderColor: borderStrong,
    labelTextColor: fg,
    loopTextColor: fg,
    activationBkgColor: mixHex(accent, surface, 0.25),
    activationBorderColor: nodeBorder,
    sequenceNumberColor: surface,
    classText: fg,
    transitionColor: muted,
    transitionLabelColor: fg,
    stateLabelColor: fg,
    stateBkg: nodeFill,
    altBackground: plainFill,
    compositeBackground: surface,
    compositeTitleBackground: plainFill,
    compositeBorder: nodeBorder,
    innerEndBackground: nodeBorder,
    specialStateColor: muted,
    rowOdd: surface,
    rowEven: plainFill,
    attributeBackgroundColorOdd: surface,
    attributeBackgroundColorEven: plainFill,
    sectionBkgColor: mixHex(accent, surfaceMuted, 0.06),
    sectionBkgColor2: mixHex(accent, surfaceMuted, 0.06),
    altSectionBkgColor: surfaceMuted,
    excludeBkgColor: plainFill,
    gridColor: border,
    taskBkgColor: mixHex(accent, surface, 0.3),
    taskBorderColor: nodeBorder,
    activeTaskBkgColor: mixHex(accent, surface, 0.5),
    activeTaskBorderColor: stroke,
    doneTaskBkgColor: plainFill,
    doneTaskBorderColor: borderStrong,
    critBkgColor: mixHex(DANGER_COLOR, surface, 0.3),
    critBorderColor: DANGER_COLOR,
    todayLineColor: DANGER_COLOR,
    taskTextColor: fg,
    taskTextDarkColor: fg,
    taskTextLightColor: fg,
    taskTextOutsideColor: fg,
    taskTextClickableColor: link,
    pieTitleTextColor: fg,
    pieSectionTextColor: fg,
    pieLegendTextColor: fg,
    pieStrokeColor: surfaceMuted,
    pieOuterStrokeColor: border,
    pieOpacity: '1',
    ...scale,
  }
}

export function buildEchartsTheme(input: DiagramThemeInput): Record<string, unknown> {
  const { palette, chartColors, fontFamily } = input
  const { fg, muted, border, borderStrong, surface } = palette.tokens
  const text = { color: fg, fontFamily }
  const secondary = { color: muted, fontFamily }
  const axis = {
    axisLine: { lineStyle: { color: borderStrong } },
    axisTick: { lineStyle: { color: borderStrong } },
    // 字体必须写在标签上：ECharts 预留标签宽度时不读取全局字体，否则会按默认字体估算而截断长标签。
    axisLabel: secondary,
    nameTextStyle: secondary,
    splitLine: { lineStyle: { color: border } },
    splitArea: { areaStyle: { color: ['transparent', mixHex(muted, surface, 0.06)] } },
    minorSplitLine: { lineStyle: { color: mixHex(border, surface, 0.5) } },
  }
  return {
    darkMode: palette.isDark,
    color: [...chartColors],
    backgroundColor: 'transparent',
    textStyle: text,
    title: { textStyle: { color: fg }, subtextStyle: { color: muted } },
    legend: { textStyle: { color: muted }, pageTextStyle: { color: muted } },
    categoryAxis: axis,
    valueAxis: axis,
    timeAxis: axis,
    logAxis: axis,
    radar: {
      axisName: secondary,
      axisLine: { lineStyle: { color: border } },
      splitLine: { lineStyle: { color: border } },
      splitArea: { areaStyle: { color: ['transparent', mixHex(muted, surface, 0.06)] } },
    },
    visualMap: { textStyle: secondary },
    dataZoom: { borderColor: border, textStyle: secondary },
    timeline: { label: secondary, lineStyle: { color: borderStrong } },
    calendar: {
      itemStyle: { color: surface, borderColor: border },
      dayLabel: secondary,
      monthLabel: secondary,
      yearLabel: secondary,
      splitLine: { lineStyle: { color: borderStrong } },
    },
    gauge: {
      title: { color: muted },
      detail: { color: fg },
      axisLabel: { color: muted },
      axisLine: { lineStyle: { color: [[1, border]] } },
    },
    // 默认的空心标记以白色填充，在深底上过于刺眼。
    ...(palette.isDark ? { line: { symbol: 'circle' } } : {}),
    graph: { lineStyle: { color: borderStrong }, label: { color: fg } },
    sankey: { label: { color: fg } },
    pie: { itemStyle: { borderColor: palette.tokens.surfaceMuted, borderWidth: 1 } },
  }
}
