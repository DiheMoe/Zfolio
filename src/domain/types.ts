export const IMAGE_FORMATS = ['png', 'jpeg', 'webp'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]

export const OUTPUT_MODES = ['single', 'paginate', 'auto'] as const
export type OutputMode = (typeof OUTPUT_MODES)[number]

export const WIDTH_PRESETS = ['desktop', 'mobile'] as const
export type WidthPreset = (typeof WIDTH_PRESETS)[number]

export const SPLIT_MODES = ['auto', 'hr', 'h2'] as const
export type SplitMode = (typeof SPLIT_MODES)[number]

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export interface QrCodeMeta {
  url: string
  label?: string
}

export interface RenderMeta {
  title?: string
  subtitle?: string
  badge?: string
  tags?: string[]
  author?: string
  footer?: string
  timestamp?: string
  watermark?: string
  qrcode?: QrCodeMeta
}

export interface StyleOverrides {
  preset?: WidthPreset
  width?: number
  padding?: number
  accent?: string
  background?: string
  fontFamily?: string
  codeFontFamily?: string
  fontSize?: number
  lineHeight?: number
  borderRadius?: number
  codeWrap?: boolean
  customCss?: string
}

export interface OutputOptions {
  mode: OutputMode
  format: ImageFormat
  scale: number
  quality: number
  compress: boolean
  maxHeight: number
  autoPaginateHeight: number
  pageHeight: number
  splitBy: SplitMode
  maxPages: number
}

export interface RenderSpec {
  markdown: string
  template?: string
  palette?: string
  parseFrontmatter: boolean
  meta: RenderMeta
  style: StyleOverrides
  output: OutputOptions
  assets: Record<string, string>
}

export interface MarkdownFeatures {
  math: boolean
  mermaid: boolean
  echarts: boolean
}

export interface RenderedPage {
  index: number
  total: number
  width: number
  height: number
  format: ImageFormat
  buffer: Buffer
}

export interface RenderOutcome {
  mode: OutputMode
  pages: RenderedPage[]
  truncated: boolean
  durationMs: number
  fromCache: boolean
}

export interface PaletteTokens {
  bg: string
  canvasBg: string
  surface: string
  surfaceMuted: string
  fg: string
  muted: string
  border: string
  borderStrong: string
  accent: string
  accentSoft: string
  link: string
  codeBg: string
  codeFg: string
  preBg: string
  preHeaderBg: string
  tableHeadBg: string
  tableStripe: string
  quoteBg: string
  quoteBorder: string
  shadow: string
  watermark: string
}

export interface PaletteDefinition {
  name: string
  description: string
  isDark: boolean
  shikiTheme: string
  mermaidTheme: 'default' | 'dark' | 'neutral'
  chartColors?: readonly string[]
  tokens: PaletteTokens
}

export interface TemplateDefaults {
  width: number
  padding: number
  fontSize: number
  lineHeight: number
  borderRadius: number
}

export interface TemplateManifest {
  name: string
  description: string
  general: boolean
  defaultPalette: string
  defaults: TemplateDefaults
  slots: string[]
}

export interface LoadedTemplate {
  manifest: TemplateManifest
  layoutHtml: string
  styleCss: string
  source: 'builtin' | 'external'
}
