import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { defineConfig } from 'tsup'

const requireFromHere = createRequire(import.meta.url)

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: false,
  splitting: false,
  dts: false,
  async onSuccess() {
    const assetsDir = join('dist', 'assets')
    mkdirSync(assetsDir, { recursive: true })
    copyFileSync(
      requireFromHere.resolve('mermaid/dist/mermaid.min.js'),
      join(assetsDir, 'mermaid.min.js'),
    )
    copyFileSync(
      requireFromHere.resolve('echarts/dist/echarts.min.js'),
      join(assetsDir, 'echarts.min.js'),
    )
  },
})
