// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GD1 (ADR 0013, section 3): one guide per package in docs/guides/, each with the five
// sections in order, each linked from its package README by an absolute repository URL.
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** The TypeScript tree, which holds `examples/` (ADR 0019 §1). */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** The repository: the nearest folder above that holds `dependency-graph.json`. */
const repositoryOf = (directory: string): string =>
  existsSync(join(directory, 'dependency-graph.json')) || dirname(directory) === directory
    ? directory
    : repositoryOf(dirname(directory))
const REPOSITORY = repositoryOf(ROOT)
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
const guides = (await readdir(join(REPOSITORY, 'docs/guides')).catch((): string[] => []))
  .filter((name) => name.endsWith('.md'))
  .map((name) => name.replace(/\.md$/, ''))
  .sort()

describe('guides', () => {
  it('FR-GD1: given docs/guides/, when it is listed, then it holds one guide per package (16 files), each with the five sections in order and linked from its package README by an absolute repository URL', async () => {
    expect(packages).toHaveLength(16)
    expect(guides).toEqual(packages)

    const problems: string[] = []
    for (const name of packages) {
      const guide = await readFile(join(REPOSITORY, 'docs/guides', `${name}.md`), 'utf8').catch(
        () => '',
      )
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
