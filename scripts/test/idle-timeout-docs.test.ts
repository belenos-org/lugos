// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `lugos-9tm.9` (review of 11 Dec, services-ts-01): the runtime's idle timeout cuts a silent AG-UI
// stream, and the cut aborts the run, since the handler ties the run's signal to `request.signal`
// and sends no keep-alive (ADR 0006 §4). `Bun.serve` closes a connection idle for 10 s by default,
// and Elysia's Bun adapter passes `idleTimeout: 30` to it. ADR 0006's probe saw no cut after 12 s
// under Elysia, which holds only below 30 s. This check reads the documents that must say so: the
// deployment notes of the ag-ui and elysia READMEs, ADR 0006's dated amendment, and an example
// that sets the value.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'

/** The documents this check reads, by path relative to the repository. */
type Documents = Readonly<Record<string, string>>

const AG_UI = 'typescript/packages/ag-ui/README.md'
const ELYSIA = 'typescript/packages/elysia/README.md'
const ADR = 'docs/decisions/0006-protocols-and-elysia.md'

/** The text of a Markdown section, from its `## ` heading to the next. */
const section = (markdown: string, heading: string) =>
  new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(
    markdown,
  )?.[1] ?? ''

/** The problems of one README's deployment notes. */
function readmeProblems(path: string, readme: string): string[] {
  const notes = section(readme, 'Deployment notes')
  const problems: string[] = []
  if (notes === '') return [`${path}: no "Deployment notes" section`]
  if (!/Bun\.serve[^\n]*\b10 s\b/.test(notes)) {
    problems.push(`${path}: the deployment notes do not name Bun.serve's 10 s idle timeout`)
  }
  if (!/Elysia[^\n]*\b30 s\b/.test(notes)) {
    problems.push(`${path}: the deployment notes do not name Elysia's 30 s idle timeout`)
  }
  if (!/idleTimeout/.test(notes)) {
    problems.push(`${path}: the deployment notes do not show the idleTimeout setting`)
  }
  return problems
}

/**
 * The problems of the documents: each README's deployment notes, ADR 0006's dated amendment on
 * idle timeouts, and the example sources, one of which must set `idleTimeout`.
 */
function documentProblems(documents: Documents, examples: Documents): string[] {
  const problems = [
    ...readmeProblems(AG_UI, documents[AG_UI] ?? ''),
    ...readmeProblems(ELYSIA, documents[ELYSIA] ?? ''),
  ]
  const adr = documents[ADR] ?? ''
  const amendment =
    /^## Amendment \d{4}-\d{2}-\d{2}: [^\n]*idle timeout[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(
      adr,
    )?.[1]
  if (amendment === undefined) {
    problems.push(`${ADR}: no dated amendment on idle timeouts`)
  } else if (!/\b10 s\b/.test(amendment) || !/\b30 s\b/.test(amendment)) {
    problems.push(`${ADR}: the amendment does not name the 10 s and 30 s defaults`)
  }
  if (/the probe showed that Elysia keeps a silent stream open(?!~~)/.test(adr)) {
    problems.push(`${ADR}: the probe conclusion of §4 is not struck through`)
  }
  if (!Object.values(examples).some((source) => /\bidleTimeout:\s*\d+/.test(source))) {
    problems.push('typescript/examples: no example sets idleTimeout')
  }
  return problems
}

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

/** The example sources outside their tests, by path. */
function exampleSources(): Documents {
  const root = 'typescript/examples'
  const sources: Record<string, string> = {}
  for (const entry of readdirSync(join(REPOSITORY, root), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    for (const file of readdirSync(join(REPOSITORY, root, entry.name))) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
      const path = `${root}/${entry.name}/${file}`
      sources[path] = read(path)
    }
  }
  return sources
}

describe('the runtime idle timeouts in the AG-UI and Elysia documents', () => {
  it("lugos-9tm.9: given the ag-ui and elysia READMEs, ADR 0006 and the examples, when they are read, then each README names Bun.serve's 10 s and Elysia's 30 s idle timeouts and shows idleTimeout, the ADR carries a dated amendment, and an example sets idleTimeout", () => {
    const documents = Object.fromEntries([AG_UI, ELYSIA, ADR].map((path) => [path, read(path)]))
    expect(documentProblems(documents, exampleSources())).toEqual([])
  })

  it('lugos-9tm.9: given planted documents, when they are checked, then a missing default, a missing setting, a missing amendment, the probe conclusion left standing and no example setting the value are each named', () => {
    const readme = (notes: string) =>
      ['# @lugos/x', '', '## Deployment notes', '', notes, '', '## Non-goals', ''].join('\n')
    const notes =
      "- **Idle timeouts:** `Bun.serve` closes an idle connection after 10 s, and Elysia's `listen` after 30 s: set `idleTimeout`."
    const good = {
      [AG_UI]: readme(notes),
      [ELYSIA]: readme(notes),
      [ADR]: [
        '### 4. SSE framing',
        '',
        '- No keep-alive: ~~the probe showed that Elysia keeps a silent stream open~~.',
        '',
        '## Amendment 2026-12-11: idle timeouts',
        '',
        'Bun.serve cuts at 10 s, Elysia at 30 s.',
        '',
      ].join('\n'),
    }
    const examples = {
      'typescript/examples/x/app.ts': 'app.listen({ port: 3000, idleTimeout: 255 })',
    }
    expect(documentProblems(good, examples)).toEqual([])

    // Planted: the documents as they were before this follow-up.
    const stale = {
      [AG_UI]: readme('- **A proxy must not buffer the response.**'),
      [ELYSIA]: '# @lugos/elysia\n',
      [ADR]: '- No keep-alive: the probe showed that Elysia keeps a silent stream open.\n',
    }
    expect(documentProblems(stale, { 'typescript/examples/x/app.ts': 'app.listen(3000)' })).toEqual(
      [
        `${AG_UI}: the deployment notes do not name Bun.serve's 10 s idle timeout`,
        `${AG_UI}: the deployment notes do not name Elysia's 30 s idle timeout`,
        `${AG_UI}: the deployment notes do not show the idleTimeout setting`,
        `${ELYSIA}: no "Deployment notes" section`,
        `${ADR}: no dated amendment on idle timeouts`,
        `${ADR}: the probe conclusion of §4 is not struck through`,
        'typescript/examples: no example sets idleTimeout',
      ],
    )
    expect(
      documentProblems(
        { ...good, [ADR]: '## Amendment 2026-12-11: idle timeouts\n\nThey cut a run.\n' },
        examples,
      ),
    ).toEqual([`${ADR}: the amendment does not name the 10 s and 30 s defaults`])
  })
})
