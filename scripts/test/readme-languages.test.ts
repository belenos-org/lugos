// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG41 (ADR 0018, section 8), Python part: the evidence test reads the Python READMEs. Each
// package README states its purpose, the install line (`pip install lugos-<name>`, the PyPI name:
// decisions, 8 Dec, "Maintainer: PyPI package READMEs"), a minimal example that py-test runs
// (`python runnable`), the API surface and the non-goals.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentWave3, presentWave4, presentWave5 } from '../lib/parity.ts'
import { allNames } from '../lib/usage-python.ts'

const ROOT = join(import.meta.dirname, '..', '..')

/** The sections of a Markdown text, by their `## ` heading. */
function sections(markdown: string): Map<string, string> {
  const found = new Map<string, string>()
  let heading = ''
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) heading = line.slice(3).trim()
    else if (heading !== '') found.set(heading, `${found.get(heading) ?? ''}${line}\n`)
  }
  return found
}

/** What a Python README misses, each naming it. */
function readmeProblems(readme: string, markdown: string, exported: readonly string[]): string[] {
  const distribution = `lugos-${readme.split('/')[1]}`
  const problems: string[] = []
  const parts = sections(markdown)
  for (const heading of ['Purpose', 'Install', 'Example', 'API surface', 'Non-goals']) {
    if (!(parts.get(heading) ?? '').trim()) problems.push(`${readme}: no "## ${heading}" section`)
  }
  const install = parts.get('Install') ?? ''
  if (!install.includes(`pip install ${distribution}`) || /TBD|not published/i.test(install)) {
    problems.push(`${readme}: the install line is not pip install ${distribution}`)
  }
  if (!(parts.get('Example') ?? '').includes('```python runnable')) {
    problems.push(`${readme}: the example is not a python runnable block`)
  }
  const surface = parts.get('API surface') ?? ''
  for (const name of exported) {
    // A name in backticks, alone or as the start of a signature: `define_tool` or `define_tool(…)`.
    if (!new RegExp(`\`${name}[\`(]`).test(surface)) {
      problems.push(`${readme}: the API surface omits ${name}`)
    }
  }
  return problems
}

const packages = readdirSync(join(ROOT, 'python'), { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() && existsSync(join(ROOT, 'python', entry.name, 'pyproject.toml')),
  )
  .map((entry) => entry.name)
  .sort()

describe('the Python READMEs', () => {
  it('FR-LANG41: given python/README.md and a README per implemented Python package, when the evidence test reads the documents, then every package README states the purpose, the install line (pip install lugos-<name>), a minimal example, the API surface and the non-goals', () => {
    // With each wave-3 package whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    expect(packages).toEqual(
      [
        ...['core', 'evals', 'hitl', 'otel', 'provider-http', 'rag', 'testing', 'tools'],
        ...presentWave3(ROOT, 'python'),
        // With each wave-4 package whose directory exists (amended in M19 T1, ADR 0024 §5; decisions, 10 Dec, "Maintainer: M19 approved").
        ...presentWave4(ROOT),
        // With each wave-5 package whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
        ...presentWave5(ROOT, 'python'),
      ].sort(),
    )
    const problems: string[] = []
    for (const name of packages) {
      const readme = `python/${name}/README.md`
      if (!existsSync(join(ROOT, readme))) {
        problems.push(`${readme}: missing`)
        continue
      }
      const init = join(ROOT, 'python', name, 'src/lugos', name.replace(/-/g, '_'), '__init__.py')
      const exported = allNames(readFileSync(init, 'utf8'))
      problems.push(...readmeProblems(readme, readFileSync(join(ROOT, readme), 'utf8'), exported))
    }
    const root = existsSync(join(ROOT, 'python/README.md'))
      ? readFileSync(join(ROOT, 'python/README.md'), 'utf8')
      : ''
    if (!root.includes('```python runnable')) problems.push('python/README.md: no runnable example')
    for (const name of packages) {
      if (!root.includes(`(${name}/README.md)`))
        problems.push(`python/README.md: no link to ${name}`)
    }
    expect(problems).toEqual([])
  })

  it('FR-LANG41: given a README missing a section, an install line still marked TBD, an example that does not run and an API surface missing a name, when the evidence test reads it, then each is named', () => {
    const markdown = [
      '# lugos-tools',
      '## Purpose',
      'Tools.',
      '## Install',
      'pip install lugos-tools  # name TBD, not published',
      '## Example',
      '```python',
      'print(1)',
      '```',
      '## API surface',
      '`define_tool`',
    ].join('\n')
    expect(readmeProblems('python/tools/README.md', markdown, ['define_tool', 'retrying'])).toEqual(
      [
        'python/tools/README.md: no "## Non-goals" section',
        'python/tools/README.md: the install line is not pip install lugos-tools',
        'python/tools/README.md: the example is not a python runnable block',
        'python/tools/README.md: the API surface omits retrying',
      ],
    )
  })
})
