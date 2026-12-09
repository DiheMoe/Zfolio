import type { ImageFormat } from '../domain/types.js'

export const WINDOW_STYLES = ['macos', 'macos-outline', 'windows', 'none'] as const
export type WindowStyle = (typeof WINDOW_STYLES)[number]

export interface BackdropPreset {
  name: string
  description: string
  css: string
  transparent?: boolean
}

const BACKDROP_LIST: readonly BackdropPreset[] = [
  {
    name: 'sunset',
    description: '暖阳紫橙渐变，高辨识度展示风',
    css: 'linear-gradient(135deg, #ff758c 0%, #ff7eb3 28%, #8e54e9 72%, #4776e6 100%)',
  },
  {
    name: 'ocean',
    description: '深海钴蓝青色渐变，清爽耐看',
    css: 'linear-gradient(135deg, #0f2027 0%, #203a43 45%, #2c5364 100%)',
  },
  {
    name: 'aurora',
    description: '极光蓝紫青渐变，现代科技感',
    css: 'linear-gradient(135deg, #1e1b4b 0%, #312e81 35%, #0284c7 75%, #2dd4bf 100%)',
  },
  {
    name: 'emerald',
    description: '森绿青翠渐变，清新低噪',
    css: 'linear-gradient(135deg, #064e3b 0%, #0f766e 50%, #34d399 100%)',
  },
  {
    name: 'candy',
    description: '柔和粉紫蓝马卡龙渐变',
    css: 'linear-gradient(135deg, #f472b6 0%, #a78bfa 50%, #60a5fa 100%)',
  },
  {
    name: 'amber',
    description: '焦糖琥珀暖色渐变',
    css: 'linear-gradient(135deg, #f59e0b 0%, #ea580c 55%, #be123c 100%)',
  },
  {
    name: 'midnight',
    description: '克制深灰蓝渐变，适合技术汇报',
    css: 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #334155 100%)',
  },
  {
    name: 'minimal',
    description: '极简浅灰白画布，干净清爽',
    css: 'linear-gradient(135deg, #e2e8f0 0%, #f1f5f9 55%, #e2e8f0 100%)',
  },
  {
    name: 'transparent',
    description: '透明背景（配合 PNG 导出悬浮窗口）',
    css: 'transparent',
    transparent: true,
  },
]

const BACKDROP_MAP = new Map<string, BackdropPreset>(
  BACKDROP_LIST.map((item) => [item.name, item]),
)

export const CURATED_CODE_THEMES = [
  'one-dark-pro',
  'tokyo-night',
  'github-dark',
  'github-light',
  'dracula',
  'catppuccin-macchiato',
  'nord',
  'vitesse-dark',
  'vitesse-light',
  'min-light',
] as const

export function listBackdrops(): readonly BackdropPreset[] {
  return BACKDROP_LIST
}

export function resolveBackdrop(value: string): { css: string; transparent: boolean } {
  const preset = BACKDROP_MAP.get(value)
  if (preset) {
    return { css: preset.css, transparent: Boolean(preset.transparent) }
  }
  const trimmed = value.trim()
  return {
    css: trimmed.replace(/[;{}<>]/g, ''),
    transparent: trimmed.toLowerCase() === 'transparent',
  }
}

export interface CodeSnapSpec {
  code: string
  language: string
  filename?: string
  theme: string
  backdrop: string
  windowStyle: WindowStyle
  lineNumbers: boolean
  startLine: number
  highlightLines: number[]
  addedLines: number[]
  removedLines: number[]
  dimUnhighlighted: boolean
  codeWrap: boolean
  fontSize: number
  lineHeight: number
  paddingX: number
  paddingY: number
  width?: number
  maxWidth: number
  borderRadius: number
  shadow: boolean
  watermark?: string
  format: ImageFormat
  scale: number
  quality: number
  compress: boolean
}
