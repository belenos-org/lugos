// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-USE7 and FR-USE8 (plan.md, M10): the cold-reader report accounts for every task and traces
// every gap to a usage test that exists; every package README links its usage tests.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { layoutOf } from '../lib/layout.ts'
import { coldReaderGaps, linksUsageTests } from '../lib/usage-docs.ts'

const root = join(import.meta.dirname, '../..')
const tree = layoutOf(root).typescript
const packages = readdirSync(join(tree, 'packages')).filter((name) =>
  existsSync(join(tree, 'packages', name, 'test/usage')),
)

describe('usage documents', () => {
  it('FR-USE8: given each package README, when it is read, then it links its usage tests', () => {
    expect(packages).toHaveLength(16)
    const missing = packages.filter(
      (name) =>
        !linksUsageTests(readFileSync(join(tree, 'packages', name, 'README.md'), 'utf8'), name),
    )
    expect(missing).toEqual([])
    expect(linksUsageTests('See [the tests](../core/test/usage).', 'tools')).toBe(false)
    expect(
      linksUsageTests(
        '[usage](https://github.com/belenos-org/lugos/tree/main/typescript/packages/tools/test/usage)',
        'tools',
      ),
    ).toBe(true)
    // The URL of the layout before M17 (ADR 0019) no longer resolves on main.
    expect(
      linksUsageTests(
        '[usage](https://github.com/belenos-org/lugos/tree/main/packages/tools/test/usage)',
        'tools',
      ),
    ).toBe(false)
  })

  it('FR-USE7: given the cold-reader report, when it is read, then every task has a result row and every gap names a usage test that exists', () => {
    const report = readFileSync(join(root, 'docs/context/usage/cold-reader.md'), 'utf8')
    const exists = (pkg: string, name: string) =>
      existsSync(join(tree, 'packages', pkg, 'test/usage', `${name}.test.ts`))
    expect(coldReaderGaps(report, exists)).toEqual({ tasks: 22, unanswered: [], unknownTests: [] })
    const broken = [
      '1. **A task.** Do it.',
      '2. **Another.** Do it.',
      '| # | Output | Learned from |',
      '|---|---|---|',
      '| 01 | `{}` | core `answer-with-a-tool` |',
      '| # | What the reader had to guess | Fixed in |',
      '|---|---|---|',
      '| 1 | a guess | core `no-such-test`: a fix |',
    ].join('\n')
    expect(coldReaderGaps(broken, exists)).toEqual({
      tasks: 2,
      unanswered: ['02'],
      unknownTests: ['core no-such-test'],
    })
  })
})
