// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D2: README blocks tagged `ts runnable` run under bun test and Vitest on Node.
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { writeBlocks, writeReadmeBlocks } from '../scripts/lib/readme.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const OUT = join(ROOT, 'node_modules/.cache/readme-blocks-run')
const blocks = await writeBlocks(ROOT, OUT)

describe('README blocks', () => {
  it('FR-D2: given the package READMEs, when the README test runs, then their ts blocks are extracted', () => {
    expect(blocks.some((block) => block.readme === 'packages/core/README.md')).toBe(true)
  })

  it('FR-D2: given a ts runnable block, when the README test runs, then the block executes', async () => {
    const markdown = "```ts runnable\nReflect.set(globalThis, 'lugosReadmeBlockRan', 42)\n```\n"
    const [block] = await writeReadmeBlocks('fixture/README.md', markdown, join(OUT, 'fixture'))
    expect(block?.runnable).toBe(true)
    await import(pathToFileURL(block?.file ?? '').href)
    expect(Reflect.get(globalThis, 'lugosReadmeBlockRan')).toBe(42)
  })

  for (const block of blocks.filter((candidate) => candidate.runnable)) {
    it(`${block.readme}:${block.line} runs`, async () => {
      await import(pathToFileURL(block.file).href)
    })
  }
})
