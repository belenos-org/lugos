// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `lugos-9s3`: what the Rust documents say about crates.io. `rust/core/README.md` and nine other
// crate READMEs kept "not published" after the eleven crates went out at 0.1.1 (decisions, 9 Dec,
// "Rust 0.1.1 published on crates.io"), and `rust/AGENTS.md` said that nothing is published.
// `readme-rust.test.ts` reads only the install sections, and it is in the pin record, so this
// check lives in a file of its own. The published version and the pin it was built at come from
// `RELEASES` (the record of each published release); the code in this repository is ahead of the
// release when the conformance pin has moved since.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RELEASES } from '../lib/corpus.ts'
import { REPOSITORY } from '../lib/layout.ts'
import { readPin } from '../lib/pin.ts'

/**
 * The crates on crates.io at the latest Rust release (decisions, 9 Dec, "Rust 0.1.1 published on
 * crates.io" and "0.1.0 yanked"). A crate published later joins it with the release's row.
 */
const ON_CRATES_IO: readonly string[] = [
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

/** What the documents are checked against. */
type Facts = {
  /** The latest Rust version on crates.io. */
  readonly version: string
  /** Whether the code in this repository is ahead of that version. */
  readonly ahead: boolean
  /** The workspace members, by folder. */
  readonly crates: readonly string[]
  /** The members on crates.io at `version`. */
  readonly published: readonly string[]
}

/** The Rust documents, by path relative to the repository. */
type Documents = Readonly<Record<string, string>>

/** The text of a Markdown section, from its `## ` heading to the next. */
const section = (markdown: string, heading: string) =>
  new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(markdown)?.[1] ?? ''

const statusLine = (markdown: string) => /^> \*\*Status:.*$/m.exec(markdown)?.[0] ?? ''

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The problems of one status line, for a crate on crates.io or not, or for the workspace. */
function statusProblems(path: string, status: string, published: boolean, facts: Facts) {
  const problems: string[] = []
  if (status === '') return [`${path}: no status line`]
  if (published) {
    if (!new RegExp(`\\b${literal(facts.version)}\\b`).test(status) || !/crates\.io/.test(status)) {
      problems.push(`${path}: the status line does not say that ${facts.version} is on crates.io`)
    }
    if (/not published|not on crates\.io|\bTBD\b|working names?/i.test(status)) {
      problems.push(`${path}: the status line says it is not published`)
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
  } else if (!/not published|not on crates\.io/i.test(status)) {
    problems.push(`${path}: the status line does not say that the crate is not on crates.io`)
  }
  return problems
}

/**
 * The problems of the Rust documents: a crate README whose status line does not match its
 * crates.io state, `rust/README.md` whose status or install claims more or less than the registry
 * holds, and `rust/AGENTS.md` saying that nothing is published.
 */
function documentProblems(documents: Documents, facts: Facts): string[] {
  const problems: string[] = []
  for (const crate of facts.crates) {
    const path = `rust/${crate}/README.md`
    const readme = documents[path] ?? ''
    problems.push(
      ...statusProblems(path, statusLine(readme), facts.published.includes(crate), facts),
    )
  }
  const readme = documents['rust/README.md'] ?? ''
  const everyCrate = facts.crates.every((crate) => facts.published.includes(crate))
  problems.push(...statusProblems('rust/README.md', statusLine(readme), true, facts))
  const install = section(readme, 'Install')
  if (!new RegExp(`\\b${literal(facts.version)}\\b`).test(install) || !/crates\.io/.test(install)) {
    problems.push(
      `rust/README.md: the install section does not name crates.io and ${facts.version}`,
    )
  }
  if (
    !everyCrate &&
    /\b(?:each|every|all)\b[^.]*\bcrates?\b[^.]*\bon crates\.io\b/i.test(install)
  ) {
    problems.push('rust/README.md: the install section says that every crate is on crates.io')
  }
  const agents = documents['rust/AGENTS.md'] ?? ''
  if (/nothing is published|working names/i.test(agents)) {
    problems.push('rust/AGENTS.md: says that nothing is published')
  }
  if (!new RegExp(`crates\\.io[^\\n]*\\b${literal(facts.version)}\\b`).test(agents)) {
    problems.push(`rust/AGENTS.md: does not say that ${facts.version} is on crates.io`)
  }
  return problems
}

/** The workspace members, from the `members` list of `rust/Cargo.toml`. */
function workspaceMembers(manifest: string): string[] {
  const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string)
}

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

describe('the Rust documents and crates.io', () => {
  it('lugos-9s3: given the Rust READMEs and rust/AGENTS.md, when their status lines are read, then each published crate names its crates.io version and says the code is ahead of it, and none says it is not published', () => {
    // The latest Rust release: `RELEASES` lists them in order.
    const release = RELEASES.filter((entry) => entry.language === 'rust').at(-1)
    expect(release).toBeDefined()
    const crates = workspaceMembers(read('rust/Cargo.toml'))
    expect(crates.length).toBeGreaterThanOrEqual(11)
    const facts: Facts = {
      version: release?.version ?? '',
      ahead: release?.pin !== readPin(REPOSITORY),
      crates,
      published: ON_CRATES_IO,
    }
    const documents = Object.fromEntries(
      ['rust/README.md', 'rust/AGENTS.md', ...crates.map((crate) => `rust/${crate}/README.md`)].map(
        (path) => [path, read(path)],
      ),
    )
    expect(documentProblems(documents, facts)).toEqual([])
  })

  it('lugos-9s3: given planted documents, when they are checked, then a stale "not published", a missing version, a missing or false "ahead", an unpublished crate called published and "nothing is published" are each named', () => {
    const readme = (status: string, install = 'On crates.io: `cargo add lugos-core`.') =>
      ['# lugos-x', '', status, '', '## Install', '', install, '', '## Example', ''].join('\n')
    const facts: Facts = {
      version: '0.1.1',
      ahead: true,
      crates: ['core', 'a2ui'],
      published: ['core'],
    }
    const good = {
      'rust/core/README.md': readme(
        "> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it.** The Rust implementation.",
      ),
      'rust/a2ui/README.md': readme('> **Status: pre-alpha, not published.** Wave 4.'),
      'rust/README.md': readme(
        "> **Status: pre-alpha, version 0.1.1 on crates.io; this repository's code is ahead of it.**",
        'The `core` crate is on crates.io: `cargo add lugos-core@0.1.1`; `a2ui` is not published.',
      ),
      'rust/AGENTS.md': '- The crates are on crates.io at 0.1.1 as `lugos-<name>`.',
    }
    expect(documentProblems(good, facts)).toEqual([])

    // Planted: the status line, install section and AGENTS.md line this fix replaces.
    const stale = {
      ...good,
      'rust/core/README.md': readme(
        '> **Status: pre-alpha, not published.** The Rust implementation.',
      ),
      'rust/a2ui/README.md': readme('> **Status: pre-alpha, version 0.1.1 on crates.io.** Wave 4.'),
      'rust/README.md': readme(
        '> **Status: pre-alpha, version 0.1.1 on crates.io.**',
        'Each crate is on crates.io and is added as usual, for example `cargo add lugos-core@0.1.1`.',
      ),
      'rust/AGENTS.md':
        '- Crate names and versions (`lugos-core` 0.1.0, …) are working names. Nothing is published or reserved.',
    }
    expect(documentProblems(stale, facts)).toEqual([
      'rust/core/README.md: the status line does not say that 0.1.1 is on crates.io',
      'rust/core/README.md: the status line says it is not published',
      "rust/core/README.md: the status line does not say that this repository's code is ahead of 0.1.1",
      'rust/a2ui/README.md: the status line does not say that the crate is not on crates.io',
      "rust/README.md: the status line does not say that this repository's code is ahead of 0.1.1",
      'rust/README.md: the install section says that every crate is on crates.io',
      'rust/AGENTS.md: says that nothing is published',
      'rust/AGENTS.md: does not say that 0.1.1 is on crates.io',
    ])

    // Once a release is cut at the current pin, "ahead" is false and must go.
    expect(documentProblems(good, { ...facts, ahead: false })).toEqual([
      'rust/core/README.md: the status line says the code is ahead of 0.1.1, which is current',
      'rust/README.md: the status line says the code is ahead of 0.1.1, which is current',
    ])
    expect(documentProblems({ ...good, 'rust/core/README.md': '# lugos-core\n' }, facts)).toEqual([
      'rust/core/README.md: no status line',
    ])
  })
})
