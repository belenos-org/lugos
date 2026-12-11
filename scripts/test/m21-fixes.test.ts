// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The fixes of M21's independent judgment that need a gate test of their own (M21 T16, row
// "Maintainer: M21 D-53 ratified; judgment findings before acceptance"). F2 (`lugos-8op.18`):
// FR-PMD21's check of `python/README.md` in `m21-evidence.test.ts` reads the status line for the
// wave-4 packages but not the install section, which said that each package is on PyPI. That file
// is in the pin record `010221ab`, and FR-PMD0 refuses an M21 window entry once the pin has moved,
// so the install section's check lives here, in a file the pin record does not cover. It is new
// after the pin `010221ab`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'

/** The text of a Markdown section, from its `## ` heading to the next. */
const section = (markdown: string, heading: string) =>
  new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(markdown)?.[1] ?? ''

/**
 * The problems of the Python README's install section: no statement that 0.1.0 is on PyPI, none
 * that the wave-4 packages are not, or a claim that every package is on PyPI.
 */
function installProblems(readme: string): string[] {
  const problems: string[] = []
  const install = section(readme, 'Install')
  if (!/\b0\.1\.0\b/.test(install) || !/\bPyPI\b/.test(install)) {
    problems.push('python/README.md: the install section does not say that 0.1.0 is on PyPI')
  }
  if (!/wave-4 packages are not/.test(install)) {
    problems.push(
      'python/README.md: the install section does not say the wave-4 packages are not on PyPI',
    )
  }
  if (/\b(?:each|every|all)\b[^.]*\bpackages?\b[^.]*\bon PyPI\b/i.test(install)) {
    problems.push('python/README.md: the install section says that every package is on PyPI')
  }
  return problems
}

describe('M21 T16 fixes', () => {
  it('F2: given python/README.md, when its install section is read, then it says that the wave 1 to 3 packages are on PyPI at 0.1.0 and the wave-4 packages are not, and never that every package is', () => {
    expect(installProblems(readFileSync(join(REPOSITORY, 'python/README.md'), 'utf8'))).toEqual([])

    // Planted: the install section T3 wrote, then the one this fix writes.
    const readme = (install: string) =>
      ['# lugos in Python', '', '## Install', '', install, '', '## Example', ''].join('\n')
    expect(
      installProblems(readme('Each package is on PyPI as `lugos-<name>`, version 0.1.0.')),
    ).toEqual([
      'python/README.md: the install section does not say the wave-4 packages are not on PyPI',
      'python/README.md: the install section says that every package is on PyPI',
    ])
    expect(
      installProblems(
        readme(
          'The eleven wave 1 to 3 packages are on PyPI as `lugos-<name>`, version 0.1.0; the wave-4 packages are not published yet.',
        ),
      ),
    ).toEqual([])
  })
})
