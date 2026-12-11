// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `lugos-9tm.14` (review of 11 Dec: coherence-ts-03, coherence-rs-01, promise-rs-03): the root
// README said that the AG-UI, A2UI, Elysia, MCP and A2A packages had Python ports "and Rust has
// none yet", although `lugos-mcp` and `lugos-a2a` are Rust workspace members since M22, not
// published and installed from the repository (`rust/README.md`, ADR 0027 §7). This check reads
// the root README against the ports' own status lines: every Python or Rust package whose README
// says it is not on its registry is named in a paragraph of the root README that says it is not
// published, a Rust one with its `cargo add --git` line, and no sentence denies the Rust ports.
// The root README's other test, `readme-root.test.ts`, is in the pin record, so this one lives in
// a file of its own.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPOSITORY } from '../lib/layout.ts'

/** A port that is in the repository but not on its registry. */
type Port = { readonly language: 'python' | 'rust'; readonly name: string }

const statusLine = (markdown: string) => /^> \*\*Status:.*$/m.exec(markdown)?.[0] ?? ''

/** Whether a port's status line says that it is not on its registry. */
const unpublished = (status: string) => /not published|not on (?:PyPI|crates\.io)/i.test(status)

/** The problems of the root README against the unpublished ports. */
function rootProblems(readme: string, ports: readonly Port[]): string[] {
  const problems: string[] = []
  const paragraphs = readme.split(/\n\s*\n/)
  if (/\bRust has (?:none|no (?:MCP|A2A)\b)/i.test(readme)) {
    problems.push('README.md: says that Rust has no MCP or A2A port')
  }
  for (const { language, name } of ports) {
    const crate = `\`lugos-${name}\``
    const said = paragraphs.some((paragraph) => {
      if (!paragraph.includes(crate) || !/not published/i.test(paragraph)) return false
      if (language === 'python') return /\bPython\b/.test(paragraph)
      return /\bRust\b/.test(paragraph) && /cargo add --git/.test(paragraph)
    })
    if (!said) {
      const how = language === 'rust' ? ', with its cargo add --git line' : ''
      problems.push(
        `README.md: does not say that the ${language === 'rust' ? 'Rust' : 'Python'} port lugos-${name} is in the repository, not published${how}`,
      )
    }
  }
  return problems
}

const read = (path: string) => readFileSync(join(REPOSITORY, path), 'utf8')

/** The packages of a language folder, those holding a README.md beside their manifest. */
function ports(language: Port['language'], manifest: string): Port[] {
  return readdirSync(join(REPOSITORY, language), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => {
      const files = readdirSync(join(REPOSITORY, language, name))
      return files.includes(manifest) && files.includes('README.md')
    })
    .filter((name) => unpublished(statusLine(read(`${language}/${name}/README.md`))))
    .sort()
    .map((name) => ({ language, name }))
}

describe('the root README and the unpublished ports', () => {
  it('lugos-9tm.14: given the root README and the Python and Rust package READMEs, when they are read, then each port whose status line says it is not on its registry is named as in the repository and not published, a Rust one with cargo add --git, and no sentence says Rust has no MCP or A2A port', () => {
    const unreleased = [...ports('python', 'pyproject.toml'), ...ports('rust', 'Cargo.toml')]
    expect(unreleased).toContainEqual({ language: 'rust', name: 'mcp' })
    expect(unreleased).toContainEqual({ language: 'rust', name: 'a2a' })
    expect(rootProblems(read('README.md'), unreleased)).toEqual([])
  })

  it('lugos-9tm.14: given planted root READMEs, when they are checked, then the old "Rust has none yet" sentence, a Rust port left out and a Rust port without its git install are each named', () => {
    const unreleased: Port[] = [
      { language: 'python', name: 'mcp' },
      { language: 'rust', name: 'mcp' },
    ]
    const good = [
      '# Lugos',
      '',
      'Their Python ports (`lugos-mcp`) are in the repository, not published. Their Rust port `lugos-mcp` is in the repository too, not published, and installs from git (`cargo add --git https://github.com/belenos-org/lugos lugos-mcp`); Rust has no AG-UI port.',
      '',
    ].join('\n')
    expect(rootProblems(good, unreleased)).toEqual([])

    // Planted: the sentence this follow-up replaces.
    const stale =
      'Use TypeScript for the MCP and A2A packages; their Python ports (`lugos-mcp`) are in the repository, not published, and Rust has none yet.\n'
    expect(rootProblems(stale, unreleased)).toEqual([
      'README.md: says that Rust has no MCP or A2A port',
      'README.md: does not say that the Rust port lugos-mcp is in the repository, not published, with its cargo add --git line',
    ])
    expect(rootProblems(good.replace(/ and installs from git \([^)]*\)/, ''), unreleased)).toEqual([
      'README.md: does not say that the Rust port lugos-mcp is in the repository, not published, with its cargo add --git line',
    ])
    expect(rootProblems('Rust has no MCP port.\n', [])).toEqual([
      'README.md: says that Rust has no MCP or A2A port',
    ])
  })
})
