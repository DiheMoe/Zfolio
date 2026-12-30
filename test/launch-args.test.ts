import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'
import { LAUNCH_ARGS } from '../src/renderer/pool.js'

it('keeps every feature switch that Playwright passes by default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zfolio-launch-args-'))
  try {
    // 用只记录参数的假浏览器拿到 Playwright 的最终命令行，无需安装真实浏览器。
    const executablePath = join(dir, 'fake-chromium.sh')
    writeFileSync(executablePath, '#!/bin/sh\nprintf "%s\\n" "$@" > "$(dirname "$0")/args.txt"\nexit 1\n')
    chmodSync(executablePath, 0o755)
    await expect(
      chromium.launch({ headless: true, args: [...LAUNCH_ARGS], executablePath }),
    ).rejects.toThrow()

    const args = readFileSync(join(dir, 'args.txt'), 'utf8').split('\n')
    for (const name of ['--enable-features=', '--disable-features=']) {
      const lists = args
        .filter((arg) => arg.startsWith(name))
        .map((arg) => arg.slice(name.length).split(','))
      expect(lists.length, name).toBeGreaterThan(1)
      // Chromium 只认最后一个同名参数，因此它必须覆盖前面所有列表。
      const effective = new Set(lists.at(-1))
      expect(lists.flat().filter((feature) => !effective.has(feature)), name).toEqual([])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
