// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `lugos-9tm.10` (review of 11 Dec: SDK-05, coherence-ts-01, packaging-ts-02, packaging-py-04,
// services-ts-03): what the package READMEs say about their registry. Each README is packed into
// its archive and becomes the package's registry page, yet all 16 TypeScript READMEs said
// "pre-alpha, not published" and "Once it is published:" while 13 packages are on npm at 0.9.0
// (decisions, 3 Dec, "lugos 0.9.0 is published"), five marked accepted milestones "(in exit)", and
// `python/hitl/README.md`, on PyPI at 0.1.0, said its managed stores "come with the next task
// (T20a2)". Python and Rust have their status checks (`python-readme-status.test.ts`,
// `rust-readme-status.test.ts`); this is the TypeScript one, plus the task ids of every language's
// package READMEs. It lives in a file of its own, so the pinned gate tests stay as they are.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RELEASES } from '../lib/corpus.ts'
import { REPOSITORY } from '../lib/layout.ts'
import { readPin } from '../lib/pin.ts'

/**
 * The packages on npm at the latest TypeScript release (decisions, 3 Dec, "lugos 0.9.0 is
 * published"; ADR 0013, amendment of 2026-12-09: `context`, `models` and `governance` join at the
 * next release). A package published later joins it with the release's row.
 */
const ON_NPM: readonly string[] = [
  'core',
  'testing',
  'provider-http',
  'tools',
  'rag',
  'hitl',
  'evals',
  'ag-ui',
  'a2ui',
  'elysia',
  'mcp',
  'otel',
  'a2a',
]

/** The repository an unpublished package is used from, in a clone. */
const CLONE = 'git clone https://github.com/belenos-org/lugos'

/** What the READMEs are checked against. */
type Facts = {
  /** The latest TypeScript version on npm. */
  readonly version: string
  /** Whether the code in this repository is ahead of that version. */
  readonly ahead: boolean
  /** The TypeScript packages, by folder. */
  readonly packages: readonly string[]
  /** The packages on npm at `version`. */
  readonly published: readonly string[]
  /** Every package folder of the three languages, whose `lugos-<name>` is no task id. */
  readonly names: readonly string[]
}

/** The READMEs, by path relative to the repository. */
type Documents = Readonly<Record<string, string>>

/** The text of a Markdown section, from its `## ` heading to the next. */
const section = (markdown: string, heading: string) =>
  new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(markdown)?.[1] ?? ''

const statusLine = (markdown: string) => /^> \*\*Status:.*$/m.exec(markdown)?.[0] ?? ''

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The task ids a registry page must not cite: a plan task (`T4`, `T20a2`) or a Beads id
 * (`lugos-9tm`, `lugos-9tm.10`), other than a package's own `lugos-<name>`.
 */
function taskIds(markdown: string, names: readonly string[]): string[] {
  const ids = [...markdown.matchAll(/(?<![\w-])T\d+(?:[a-z]\d*)?(?![\w-])/g)].map((m) => m[0])
  for (const [id, name = ''] of markdown.matchAll(
    /(?<![\w-])lugos-([a-z0-9]{3})(?:\.\d+)?(?![\w-])/g,
  )) {
    if (!names.includes(name) || id.includes('.')) ids.push(id)
  }
  return ids
}

/** The problems of what any packed README says: stale registry claims and task ids. */
function packedProblems(path: string, readme: string, names: readonly string[]): string[] {
  const problems: string[] = []
  for (const [phrase, pattern] of [
    ['not published', /not published/i],
    ['once it is published', /once it is published/i],
    ['not on PyPI', /not on PyPI/i],
    ['TBD', /\bTBD\b/],
    ['(in exit)', /\(in exit\)/i],
  ] as const) {
    if (pattern.test(readme)) problems.push(`${path}: says "${phrase}"`)
  }
  const ids = taskIds(readme, names)
  if (ids.length > 0) problems.push(`${path}: cites the task ids ${ids.join(', ')}`)
  return problems
}

/**
 * The problems of the TypeScript READMEs: each status line against the package's npm state, each
 * install section (from npm for a published package, from a clone otherwise), and what any packed
 * README must not say.
 */
function readmeProblems(documents: Documents, facts: Facts): string[] {
  const problems: string[] = []
  for (const name of facts.packages) {
    const path = `typescript/packages/${name}/README.md`
    const readme = documents[path] ?? ''
    const status = statusLine(readme)
    const install = section(readme, 'Install')
    const fromNpm = new RegExp(`\\b(?:bun add|npm install)\\b[^\\n]*@lugos/${literal(name)}\\b`)
    const published = facts.published.includes(name)
    if (status === '') problems.push(`${path}: no status line`)
    else if (published) {
      if (!new RegExp(`\\b${literal(facts.version)}\\b[^\\n]*\\bnpm\\b`).test(status)) {
        problems.push(`${path}: the status line does not say that ${facts.version} is on npm`)
      }
      if (/not on npm/i.test(status)) {
        problems.push(`${path}: the status line says that a package on npm is not`)
      }
      const saysAhead = /ahead of/i.test(status)
      if (facts.ahead && !saysAhead) {
        problems.push(
          `${path}: the status line does not say that this repository's code is ahead of ${facts.version}`,
        )
      }
      if (!facts.ahead && saysAhead) {
        problems.push(
          `${path}: the status line says the code is ahead of ${facts.version}, which is current`,
        )
      }
    } else if (!/not on npm/i.test(status)) {
      problems.push(`${path}: the status line does not say that the package is not on npm`)
    }
    if (published && !fromNpm.test(install)) {
      problems.push(`${path}: the install section does not install @lugos/${name} from npm`)
    }
    if (!published && fromNpm.test(install)) {
      problems.push(`${path}: installs @lugos/${name} from npm, where it is not published`)
    }
    if (!published && !install.includes(CLONE)) {
      problems.push(`${path}: the install section does not use the package from a clone`)
    }
    problems.push(...packedProblems(path, readme, facts.names))
  }
  return problems
}

/** The problems of the Python and Rust package READMEs: task ids only. */
function portProblems(documents: Documents, names: readonly string[]): string[] {
  return Object.entries(documents).flatMap(([path, readme]) => {
    const ids = taskIds(readme, names)
    return ids.length > 0 ? [`${path}: cites the task ids ${ids.join(', ')}`] : []
  })
}

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

/** The package folders of a language folder: those holding a README.md beside a manifest. */
function folders(root: string, manifest: string): string[] {
  return readdirSync(join(REPOSITORY, root), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => {
      const files = readdirSync(join(REPOSITORY, root, name))
      return files.includes(manifest) && files.includes('README.md')
    })
    .sort()
}

describe('the package READMEs and their registries', () => {
  it('lugos-9tm.10: given the TypeScript package READMEs, when they are read, then each published package names its npm version, says the code is ahead of it and installs from npm, each unpublished one says it is not on npm and is used from a clone, and none says "not published", "not on PyPI", TBD, "(in exit)" or a task id; nor does a Python or Rust package README cite a task id', () => {
    const release = RELEASES.filter((entry) => entry.language === 'typescript').at(-1)
    expect(release).toBeDefined()
    const packages = folders('typescript/packages', 'package.json')
    expect(packages.length).toBeGreaterThanOrEqual(16)
    const python = folders('python', 'pyproject.toml')
    const rust = folders('rust', 'Cargo.toml')
    const facts: Facts = {
      version: release?.version ?? '',
      ahead: release?.pin !== readPin(REPOSITORY),
      packages,
      published: ON_NPM,
      names: [...new Set([...packages, ...python, ...rust])],
    }
    const documents = Object.fromEntries(
      packages.map((name) => `typescript/packages/${name}/README.md`).map((p) => [p, read(p)]),
    )
    const ports = Object.fromEntries(
      [...python.map((name) => `python/${name}`), ...rust.map((name) => `rust/${name}`)]
        .map((folder) => `${folder}/README.md`)
        .map((p) => [p, read(p)]),
    )
    expect([...readmeProblems(documents, facts), ...portProblems(ports, facts.names)]).toEqual([])
  })

  it('lugos-9tm.10: given planted READMEs, when they are checked, then a stale "not published", a missing version or "ahead", an install from the wrong place, "(in exit)", TBD, "not on PyPI" and task ids are each named', () => {
    const readme = (status: string, install: string, body = '') =>
      ['# @lugos/x', '', status, '', '## Install', '', install, '', '## Example', '', body].join(
        '\n',
      )
    const facts: Facts = {
      version: '0.9.0',
      ahead: true,
      packages: ['core', 'models'],
      published: ['core'],
      names: ['core', 'models', 'mcp'],
    }
    const good = {
      'typescript/packages/core/README.md': readme(
        "> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** M1.",
        'Version 0.9.0 is on npm:\n\n```sh\nbun add @lugos/core\n```',
        'Its Python port is `lugos-mcp`, a published article.',
      ),
      'typescript/packages/models/README.md': readme(
        '> **Status: pre-alpha, not on npm yet: it is published with the next release.** M12.',
        `Use it from a clone:\n\n\`\`\`sh\n${CLONE}\ncd lugos\nbun install\n\`\`\``,
      ),
    }
    expect(readmeProblems(good, facts)).toEqual([])

    // Planted: the status lines and install sections this follow-up replaces.
    const stale = {
      'typescript/packages/core/README.md': readme(
        '> **Status: pre-alpha, not published.** Milestone M14 (in exit): TBD.',
        'Not published yet. Once it is published:\n\n```sh\nbun add @lugos/core\n```',
        'Since T20a2 and lugos-9tm.10 (lugos-zzo), and not on PyPI.',
      ),
      'typescript/packages/models/README.md': readme(
        '> **Status: pre-alpha. Version 0.9.0 is on npm.** M12.',
        '```sh\nbun add @lugos/models\n```',
      ),
    }
    expect(readmeProblems(stale, facts)).toEqual([
      'typescript/packages/core/README.md: the status line does not say that 0.9.0 is on npm',
      "typescript/packages/core/README.md: the status line does not say that this repository's code is ahead of 0.9.0",
      'typescript/packages/core/README.md: says "not published"',
      'typescript/packages/core/README.md: says "once it is published"',
      'typescript/packages/core/README.md: says "not on PyPI"',
      'typescript/packages/core/README.md: says "TBD"',
      'typescript/packages/core/README.md: says "(in exit)"',
      'typescript/packages/core/README.md: cites the task ids T20a2, lugos-9tm.10, lugos-zzo',
      'typescript/packages/models/README.md: the status line does not say that the package is not on npm',
      'typescript/packages/models/README.md: installs @lugos/models from npm, where it is not published',
      'typescript/packages/models/README.md: the install section does not use the package from a clone',
    ])

    // Once a release is cut at the current pin, "ahead" is false and must go.
    expect(readmeProblems(good, { ...facts, ahead: false })).toEqual([
      'typescript/packages/core/README.md: the status line says the code is ahead of 0.9.0, which is current',
    ])
    expect(
      readmeProblems({ ...good, 'typescript/packages/core/README.md': '# @lugos/core\n' }, facts),
    ).toEqual([
      'typescript/packages/core/README.md: no status line',
      'typescript/packages/core/README.md: the install section does not install @lugos/core from npm',
    ])
    expect(
      portProblems(
        {
          'python/hitl/README.md':
            '> **Status: pre-alpha.** The managed stores come with the next task (T20a2).',
          'rust/mcp/README.md': 'Install `lugos-mcp` from git.',
        },
        facts.names,
      ),
    ).toEqual(['python/hitl/README.md: cites the task ids T20a2'])
  })
})
