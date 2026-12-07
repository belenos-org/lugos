// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-D2, FR-GD3: README and guide blocks tagged `ts runnable` run under bun test and Vitest on
// Node, behind the suite-wide denyNetwork.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { REPOSITORY, repositoryLayout } from '../../scripts/lib/layout.ts'
import { writeBlocks, writeReadmeBlocks } from '../../scripts/lib/readme.ts'

const ROOT = REPOSITORY
const OUT = join(ROOT, 'node_modules/.cache/readme-blocks-run')
const blocks = await writeBlocks(repositoryLayout(ROOT), OUT)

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

  it('FR-GD3: given a guide whose ts runnable block makes an outbound request, when the README test runs it under denyNetwork, then the block fails and the request is refused', async () => {
    const fixture = join(ROOT, 'node_modules/.cache/readme-blocks-guide-fixture')
    await mkdir(join(fixture, 'docs/guides'), { recursive: true })
    await writeFile(
      join(fixture, 'docs/guides/planted.md'),
      "# Planted\n\n```ts runnable\nawait fetch('https://example.invalid/agent')\n```\n",
    )
    const [block] = await writeBlocks(fixture, join(fixture, '.blocks'))
    expect(block?.readme).toBe('docs/guides/planted.md')
    expect(block?.runnable).toBe(true)
    // A stacked denial records this planted attempt, so the suite-wide one sees none.
    const denial = denyNetwork()
    try {
      await expect(import(pathToFileURL(block?.file ?? '').href)).rejects.toThrow(/denyNetwork/)
      expect(denial.attempts).toEqual([{ api: 'fetch', target: 'https://example.invalid/agent' }])
    } finally {
      denial.restore()
    }
  })

  it('FR-GD3: given the guides, when the README test runs, then every guide has a ts runnable block', () => {
    const guides = new Set(
      blocks.filter((block) => block.readme.startsWith('docs/guides/')).map((b) => b.readme),
    )
    const runnable = new Set(
      blocks
        .filter((block) => block.readme.startsWith('docs/guides/') && block.runnable)
        .map((block) => block.readme),
    )
    expect(guides.size).toBeGreaterThan(0)
    expect([...guides].filter((guide) => !runnable.has(guide))).toEqual([])
  })

  for (const block of blocks.filter((candidate) => candidate.runnable)) {
    it(`${block.readme}:${block.line} runs`, async () => {
      await import(pathToFileURL(block.file).href)
    })
  }
})
