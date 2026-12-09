import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getPalette } from '../src/domain/palettes.js'
import { FontRegistry } from '../src/renderer/fonts.js'
import { composeHtmlDocument } from '../src/template/composer.js'
import { TemplateRegistry } from '../src/template/loader.js'

const BUILTIN_DIR = resolve(process.cwd(), 'templates')

describe('template registry and composer', () => {
  it('loads built-in templates and lets external templates add or override by name', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'zfolio-tpl-'))
    try {
      const writeTpl = (name: string, desc: string) => {
        const dir = join(tempDir, name)
        mkdirSync(dir)
        writeFileSync(
          join(dir, 'template.json'),
          JSON.stringify({
            name,
            description: desc,
            defaultPalette: 'light',
            defaults: { width: 700, padding: 24, fontSize: 15, lineHeight: 1.6, borderRadius: 12 },
            slots: ['body'],
          }),
        )
        writeFileSync(join(dir, 'layout.html'), '<section class="ext">{{body}}</section>')
        writeFileSync(join(dir, 'style.css'), '.ext { background: var(--zf-bg); }')
      }

      writeTpl('brand-card', '新增外部模板')
      writeTpl('brief', '覆盖内置 brief')

      const registry = new TemplateRegistry(BUILTIN_DIR, tempDir)
      expect(registry.get('brand-card').source).toBe('external')
      expect(registry.get('brief').source).toBe('external')
      expect(registry.get('brief').manifest.description).toBe('覆盖内置 brief')
      expect(registry.get('card').source).toBe('builtin')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('escapes meta slots and prevents style tag breakout in customCss', () => {
    const registry = new TemplateRegistry(BUILTIN_DIR)
    const html = composeHtmlDocument({
      template: registry.get('brief'),
      palette: getPalette('light'),
      bodyHtml: '<p>正文</p>',
      meta: { title: '<img src=x onerror=alert(1)>' },
      style: { customCss: 'body{}</style><script>alert(1)</script>' },
      features: { math: false, mermaid: false, echarts: false },
      includePageSlot: false,
      locale: 'zh-CN',
    })

    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('</style><script>')
  })

  it('loads custom font files and emits @font-face declarations', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'zfolio-font-'))
    try {
      writeFileSync(join(tempDir, 'JetBrains-Mono-Bold.woff2'), Buffer.from('fake-woff2'))
      const fonts = new FontRegistry(tempDir)
      expect(fonts.families).toEqual(['JetBrains Mono'])
      expect(fonts.css).toContain('font-weight: 700')
      expect(fonts.resolve('JetBrains-Mono-Bold.woff2')?.contentType).toBe('font/woff2')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
