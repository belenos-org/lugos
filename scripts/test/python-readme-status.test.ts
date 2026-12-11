// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `lugos-3dv`: what the Python READMEs say about PyPI. The wave-4 READMEs told readers
// `pip install lugos-mcp` although nothing is published under that name, so anyone who published
// it first would be installed by a reader following them (ADR 0027 §15, Q7: the maintainer chose
// (b) for Rust, "not published" and an install from the repository until the release, with this
// follow-up for Python). The pinned `py-metadata.test.ts` refuses "not published" anywhere in a
// package README, which becomes its PyPI page, and the pinned `readme-languages.test.ts`
// (FR-LANG41) requires `pip install lugos-<name>` in its Install section without "not published":
// so an unpublished package's README says "not on PyPI yet" and installs it as a PEP 508 direct
// reference, `lugos-<name>@git+<repository>#subdirectory=python/<name>`. This check lives in a
// file of its own, since those two are in the pin record.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'
import { pythonPackageDirectories } from '../lib/size-languages.ts'

/**
 * The distributions on PyPI, by folder (decisions, 8 Dec, "Maintainer: PyPI names and version",
 * and `python/AGENTS.md`). A package published later joins it with the release's row.
 */
const ON_PYPI: readonly string[] = [
  'core',
  'testing',
  'provider-http',
  'tools',
  'hitl',
  'rag',
  'evals',
  'otel',
  'context',
  'models',
  'governance',
]

/** The repository an unpublished package installs from. */
const REPOSITORY_URL = 'git+https://github.com/belenos-org/lugos'

/** The Python READMEs, by path relative to the repository. */
type Documents = Readonly<Record<string, string>>

const statusLine = (markdown: string) => /^> \*\*Status:.*$/m.exec(markdown)?.[0] ?? ''

/** One `lugos-*` requirement of an install command: its name and its direct URL, if any. */
type Requirement = { readonly name: string; readonly url: string | undefined }

/**
 * The `lugos-*` requirements of each `pip install`, `uv pip install` or `uv add` command of a
 * Markdown text, in code blocks or inline code; a line ending with `\` goes on.
 */
function installCommands(markdown: string): Requirement[][] {
  const text = markdown.replace(/\\\n/g, ' ')
  const commands: Requirement[][] = []
  for (const [, rest = ''] of text.matchAll(/\b(?:pip install|uv add)\b([^\n`]*)/g)) {
    const requirements: Requirement[] = []
    const pattern = /(?<![\w-])(lugos-[a-z0-9-]*[a-z0-9])(?:\[[^\]]*\])?(?:\s*@\s*([^\s'"`;]+))?/g
    for (const [, name = '', url] of rest.matchAll(pattern)) requirements.push({ name, url })
    commands.push(requirements)
  }
  return commands
}

/**
 * The problems of the Python READMEs: a package's status line that does not match its PyPI state,
 * an unpublished package without an install line from the repository, and any install command
 * that takes an unpublished package from the registry, takes a package from a wrong place, or
 * mixes the repository and the registry for the lugos packages of one command.
 */
function readmeProblems(documents: Documents, packages: readonly string[]): string[] {
  const problems: string[] = []
  const unpublished = new Set(packages.filter((name) => !ON_PYPI.includes(name)))
  const direct = (name: string) => `${REPOSITORY_URL}#subdirectory=python/${name}`
  for (const name of packages) {
    const path = `python/${name}/README.md`
    const readme = documents[path] ?? ''
    const status = statusLine(readme)
    if (status === '') problems.push(`${path}: no status line`)
    else if (unpublished.has(name) && !/not on PyPI/i.test(status)) {
      problems.push(`${path}: the status line does not say that the package is not on PyPI`)
    } else if (!unpublished.has(name) && /not on PyPI|not published/i.test(status)) {
      problems.push(`${path}: the status line says that a package on PyPI is not`)
    }
    const own = installCommands(readme).some((command) =>
      command.some((r) => r.name === `lugos-${name}` && r.url === direct(name)),
    )
    if (unpublished.has(name) && !own) {
      problems.push(`${path}: no install line of lugos-${name} from the repository`)
    }
  }
  for (const [path, markdown] of Object.entries(documents)) {
    for (const command of installCommands(markdown)) {
      const fromGit = command.some((r) => r.url !== undefined)
      for (const { name, url } of command) {
        const folder = name.slice('lugos-'.length)
        if (url === undefined && unpublished.has(folder)) {
          problems.push(`${path}: installs ${name} from PyPI, where it is not published`)
        } else if (url === undefined && fromGit) {
          problems.push(`${path}: installs ${name} from PyPI beside packages from the repository`)
        } else if (url !== undefined && url !== direct(folder)) {
          problems.push(`${path}: installs ${name} from ${url}, not ${direct(folder)}`)
        }
      }
    }
  }
  return problems
}

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

describe('the Python READMEs and PyPI', () => {
  it('lugos-3dv: given python/README.md and every package README, when their status lines and install commands are read, then each unpublished package says it is not on PyPI and installs from the repository, and no README installs an unpublished name from the registry', async () => {
    const packages = await pythonPackageDirectories(REPOSITORY)
    expect(packages.length).toBeGreaterThanOrEqual(15)
    const documents = Object.fromEntries(
      ['python/README.md', ...packages.map((name) => `python/${name}/README.md`)].map((path) => [
        path,
        read(path),
      ]),
    )
    expect(readmeProblems(documents, packages)).toEqual([])
  })

  it('lugos-3dv: given planted READMEs, when they are checked, then a registry install of an unpublished name, a missing install from the repository, a wrong subdirectory, a registry dependency beside repository ones and a status line contradicting PyPI are each named', () => {
    const readme = (status: string, install: string) =>
      ['# lugos-x (Python)', '', status, '', '## Install', '', '```sh', install, '```', ''].join(
        '\n',
      )
    const git = (name: string, folder = name) =>
      `lugos-${name}@git+https://github.com/belenos-org/lugos#subdirectory=python/${folder}`
    const packages = ['core', 'mcp']
    const good = {
      'python/core/README.md': readme('> **Status: pre-alpha.** Core.', 'pip install lugos-core'),
      'python/mcp/README.md': readme(
        '> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.**',
        `pip install ${git('mcp')} \\\n  ${git('core')}`,
      ),
      'python/README.md': readme('> **Status: pre-alpha.**', 'pip install lugos-core'),
    }
    expect(readmeProblems(good, packages)).toEqual([])

    // Planted: the install line this fix replaces, and its status line.
    const registry = {
      ...good,
      'python/mcp/README.md': readme(
        '> **Status: pre-alpha.** Wave 4.',
        'pip install lugos-mcp lugos-hitl lugos-core',
      ),
    }
    expect(readmeProblems(registry, packages)).toEqual([
      'python/mcp/README.md: the status line does not say that the package is not on PyPI',
      'python/mcp/README.md: no install line of lugos-mcp from the repository',
      'python/mcp/README.md: installs lugos-mcp from PyPI, where it is not published',
    ])

    // Planted: an unpublished name in prose or with uv, a wrong subdirectory, a registry
    // dependency beside the repository, and a published package said to be unpublished.
    const mixed = {
      'python/core/README.md': readme(
        '> **Status: pre-alpha, not on PyPI yet.** Core.',
        'pip install lugos-core',
      ),
      'python/mcp/README.md': readme(
        '> **Status: pre-alpha, not on PyPI yet.**',
        `pip install ${git('mcp')} lugos-core`,
      ),
      'python/README.md': [
        readme('> **Status: pre-alpha.**', `uv add ${git('mcp', 'a2a')}`),
        'Then `pip install lugos-mcp[extra]==0.1.0`.',
      ].join('\n'),
    }
    expect(readmeProblems(mixed, packages)).toEqual([
      'python/core/README.md: the status line says that a package on PyPI is not',
      'python/mcp/README.md: installs lugos-core from PyPI beside packages from the repository',
      'python/README.md: installs lugos-mcp from git+https://github.com/belenos-org/lugos#subdirectory=python/a2a, not git+https://github.com/belenos-org/lugos#subdirectory=python/mcp',
      'python/README.md: installs lugos-mcp from PyPI, where it is not published',
    ])
    expect(
      readmeProblems({ ...good, 'python/core/README.md': '# lugos-core\n' }, packages),
    ).toEqual(['python/core/README.md: no status line'])
  })
})
