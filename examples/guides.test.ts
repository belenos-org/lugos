// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GD1 (ADR 0013, section 3): one guide per package in docs/guides/, each with the five
// sections in order, each linked from its package README by an absolute repository URL.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** The sections of a guide, in this order, as level-2 headings. */
const SECTIONS = [
  'The problem',
  'A complete program',
  'The steps',
  'Failure cases',
  'Next guide',
] as const
const guideUrl = (name: string) =>
  `https://github.com/belenos-org/lugos/blob/main/docs/guides/${name}.md`

const packages = (await readdir(join(ROOT, 'packages'), { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const guides = (await readdir(join(ROOT, 'docs/guides')).catch((): string[] => []))
  .filter((name) => name.endsWith('.md'))
  .map((name) => name.replace(/\.md$/, ''))
  .sort()

describe('guides', () => {
  it('FR-GD1: given docs/guides/, when it is listed, then it holds one guide per package (16 files), each with the five sections in order and linked from its package README by an absolute repository URL', async () => {
    expect(packages).toHaveLength(16)
    expect(guides).toEqual(packages)

    const problems: string[] = []
    for (const name of packages) {
      const guide = await readFile(join(ROOT, 'docs/guides', `${name}.md`), 'utf8').catch(() => '')
      const headings = [...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1]?.trim())
      if (JSON.stringify(headings) !== JSON.stringify(SECTIONS)) {
        problems.push(`docs/guides/${name}.md: sections ${JSON.stringify(headings)}`)
      }
      const readme = await readFile(join(ROOT, 'packages', name, 'README.md'), 'utf8')
      if (!readme.includes(`](${guideUrl(name)})`)) {
        problems.push(`packages/${name}/README.md: no link to ${guideUrl(name)}`)
      }
    }
    expect(problems).toEqual([])
  })
})
