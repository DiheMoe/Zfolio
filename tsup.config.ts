import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig } from 'tsup'

const requireFromHere = createRequire(import.meta.url)

const BUNDLED_DEPS = [
  '@fastify/swagger',
  '@mdit/plugin-katex',
  'fastify',
  'fastify-type-provider-zod',
  'katex',
  'markdown-it',
  'markdown-it-footnote',
  'markdown-it-mark',
  'markdown-it-sub',
  'markdown-it-sup',
  'markdown-it-task-lists',
  'qrcode',
  'yaml',
  'zod',
]

export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  minify: true,
  sourcemap: false,
  splitting: false,
  dts: false,
  noExternal: BUNDLED_DEPS,
  esbuildPlugins: [
    {
      name: 'bundle-katex-mhchem',
      setup(build) {
        build.onLoad({ filter: /@mdit[\\/]plugin-katex[\\/]lib[\\/]index\.js$/ }, (args) => {
          const source = readFileSync(args.path, 'utf8')
          const patched = `import "katex/contrib/mhchem";\n${source.replace(
            /\b[a-zA-Z_$][\w$]*\(["']katex\/contrib\/mhchem["']\)/g,
            'void 0',
          )}`
          return { contents: patched, loader: 'js' }
        })
      },
    },
  ],
  banner: {
    js: "import { createRequire as __zfolioCreateRequire } from 'node:module'; const require = __zfolioCreateRequire(import.meta.url);",
  },
  async onSuccess() {
    const assetsDir = join('dist', 'assets')
    const katexDir = join(assetsDir, 'katex')
    const katexFontsOut = join(katexDir, 'fonts')
    mkdirSync(katexFontsOut, { recursive: true })

    writeFileSync(
      join(assetsDir, 'mermaid.min.js.gz'),
      gzipSync(readFileSync(requireFromHere.resolve('mermaid/dist/mermaid.min.js')), { level: 9 }),
    )
    writeFileSync(
      join(assetsDir, 'echarts.min.js.gz'),
      gzipSync(readFileSync(requireFromHere.resolve('echarts/dist/echarts.min.js')), { level: 9 }),
    )

    const katexCssPath = requireFromHere.resolve('katex/dist/katex.min.css')
    const rawCss = readFileSync(katexCssPath, 'utf8')
    const trimmedCss = rawCss.replace(/src:\s*([^;]+);/g, (full, srcs: string) => {
      const match = /url\(["']?([^)"'\s]+\.woff2)["']?\)/.exec(srcs)
      return match?.[1] ? `src: url("${match[1]}") format("woff2");` : full
    })
    writeFileSync(join(katexDir, 'katex.min.css'), trimmedCss, 'utf8')

    const katexFontsSrc = join(dirname(katexCssPath), 'fonts')
    for (const file of readdirSync(katexFontsSrc)) {
      if (file.endsWith('.woff2')) {
        copyFileSync(join(katexFontsSrc, file), join(katexFontsOut, file))
      }
    }
  },
})
