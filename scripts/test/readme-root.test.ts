// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D2 extended to the root README (decisions, 7 Dec, "Maintainer: documents may name other
// frameworks"): its `ts` blocks are type-checked by check-readme like a package README's, and its
// quickstart, tagged `ts runnable`, runs offline in typescript/examples/readme-blocks.test.ts.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { writeBlocks } from '../lib/readme.ts'

const OUT = join(REPOSITORY, 'node_modules/.cache/readme-root-blocks')

describe('root README blocks', () => {
  it('FR-D2: given a tree whose root README has a ts block, when the blocks are written, then the block is extracted under README.md', async () => {
    const fixture = join(REPOSITORY, 'node_modules/.cache/readme-root-fixture')
    await mkdir(join(fixture, 'typescript/packages'), { recursive: true })
    await writeFile(join(fixture, 'README.md'), '# Planted\n\n```ts runnable\nconst a = 1\n```\n')
    const blocks = await writeBlocks(fixture, join(fixture, '.blocks'))
    expect(blocks.map(({ readme, line, runnable }) => ({ readme, line, runnable }))).toEqual([
      { readme: 'README.md', line: 3, runnable: true },
    ])
  })

  it('FR-D2: given the root README, when the blocks are written, then it holds a quickstart tagged ts runnable', async () => {
    const blocks = await writeBlocks(REPOSITORY, OUT)
    expect(blocks.some(({ readme, runnable }) => readme === 'README.md' && runnable)).toBe(true)
  })
})
