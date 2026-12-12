// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG41 (Rust part): `rust/README.md` and a README per crate. Each crate README is its crate's
// documentation (`#![doc = include_str!("../README.md")]`), so `cargo test --doc` in rs-check runs
// its `rust` blocks; this test reads what each one states.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentRustWave4, presentWave3, presentWave5, RUST_WAVE_4, WAVE_5 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** The crates of the Rust workspace, from the `members` list of `rust/Cargo.toml`. */
const workspaceMembers = (manifest: string): string[] => {
  const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string)
}
const CRATES = workspaceMembers(read('rust/Cargo.toml'))

/** The status line of a README, `> **Status: …`. */
const statusLine = (text: string) => /^> \*\*Status:.*$/m.exec(text)?.[0] ?? ''

/**
 * The problems of a crate README's install section (FR-LANG41): it names `cargo add lugos-<crate>`
 * and says nothing of "TBD", "not published" or working names. A Rust wave-4 crate whose status
 * line says it is not published (ADR 0027 §7, Q7 (b); FR-RPP15) installs from the repository
 * instead, with `cargo add --git https://github.com/belenos-org/lugos lugos-<crate>`, and never
 * tells readers to `cargo add` a name crates.io does not hold for lugos, until its release changes
 * the status line (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
 * So does a wave-5 crate, `ag-ui` or `axum` (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
 */
function installProblems(crate: string, text: string): string[] {
  const path = `rust/${crate}/README.md`
  const install = text.split('## Install')[1]?.split('\n## ')[0] ?? ''
  const fromCrates = new RegExp(`cargo add (?:--dev )?lugos-${crate}\\b`).test(install)
  const problems: string[] = []
  const late = [...RUST_WAVE_4, ...WAVE_5.rust]
  if (late.includes(crate) && /not published|not on crates\.io/i.test(statusLine(text))) {
    const fromGit = new RegExp(
      `cargo add --git https://github\\.com/belenos-org/lugos lugos-${crate}\\b`,
    ).test(install)
    if (!fromGit) problems.push(`${path}: the install section does not install from the repository`)
    if (fromCrates) problems.push(`${path}: the install section adds lugos-${crate} from crates.io`)
    if (/TBD|working names/i.test(install)) problems.push(`${path}: the install section says TBD`)
    return problems
  }
  if (!fromCrates) problems.push(`${path}: the install section has no cargo add lugos-${crate}`)
  if (/TBD|not published|working names/i.test(install)) {
    problems.push(`${path}: the install section says TBD, not published or working names`)
  }
  return problems
}

/** The level-2 headings of a Markdown text. */
const headings = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())

describe('the Rust READMEs', () => {
  it('FR-LANG41: given the Rust workspace, when the evidence test lists its crates, then it finds all eight members of rust/Cargo.toml', () => {
    // With each wave-3 crate whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    // With each Rust wave-4 crate whose directory exists (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    expect([...CRATES].sort()).toEqual(
      [
        ...['core', 'evals', 'hitl', 'otel', 'provider-http', 'rag', 'testing', 'tools'],
        ...presentWave3(ROOT, 'rust'),
        ...presentRustWave4(ROOT),
        // With each wave-5 crate whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
        ...presentWave5(ROOT, 'rust'),
      ].sort(),
    )
  })

  it('FR-LANG41: given a README per implemented crate, when the evidence test reads them, then each states the purpose, the crates.io install line, a minimal example, the API surface and the non-goals, and is its crate documentation', () => {
    // The install line names the crates.io crate since 0.1.0 was published (amended on 9 Dec,
    // decisions "Maintainer: crates.io 0.1.1 with semver bounds, README window, yank of 0.1.0").
    const missing: string[] = []
    for (const crate of CRATES) {
      const path = `rust/${crate}/README.md`
      expect(existsSync(join(ROOT, path)), path).toBe(true)
      const text = read(path)
      for (const heading of ['Purpose', 'Install', 'Example', 'API surface', 'Non-goals']) {
        if (!headings(text).includes(heading)) missing.push(`${path}: no "## ${heading}" section`)
      }
      // A Rust wave-4 crate not yet published installs from the repository (installProblems).
      missing.push(...installProblems(crate, text))
      expect(text, path).toMatch(/```rust\n/)
      expect(read(`rust/${crate}/src/lib.rs`), path).toContain(
        '#![doc = include_str!("../README.md")]',
      )
    }
    expect(missing).toEqual([])
  })

  it('FR-RPP15: given planted READMEs, when their install sections are read, then a Rust wave-4 crate whose status line says it is not published installs from the repository and never from crates.io, a published crate keeps its cargo add line, and an earlier crate saying not published fails', () => {
    const readme = (crate: string, status: string, install: string) =>
      [
        `# lugos-${crate}`,
        '',
        `> **Status: ${status}** The Rust implementation.`,
        '',
        '## Install',
        '',
        install,
        '',
        '## Example',
        '',
      ].join('\n')
    const git = (crate: string) =>
      `Not published yet: \`cargo add --git https://github.com/belenos-org/lugos lugos-${crate}\`.`
    expect(installProblems('mcp', readme('mcp', 'pre-alpha, not published.', git('mcp')))).toEqual(
      [],
    )
    expect(
      installProblems('axum', readme('axum', 'pre-alpha, not published.', git('axum'))),
    ).toEqual([])
    expect(
      installProblems(
        'a2a',
        readme(
          'a2a',
          'pre-alpha. Version 0.2.0 is on crates.io.',
          'On crates.io: `cargo add lugos-a2a`.',
        ),
      ),
    ).toEqual([])
    expect(
      installProblems(
        'mcp',
        readme('mcp', 'pre-alpha, not published.', 'On crates.io: `cargo add lugos-mcp`.'),
      ),
    ).toEqual([
      'rust/mcp/README.md: the install section does not install from the repository',
      'rust/mcp/README.md: the install section adds lugos-mcp from crates.io',
    ])
    expect(
      installProblems('core', readme('core', 'pre-alpha, not published.', git('core'))),
    ).toEqual([
      'rust/core/README.md: the install section has no cargo add lugos-core',
      'rust/core/README.md: the install section says TBD, not published or working names',
    ])
  })

  it('FR-LANG41: given rust/README.md and the core README, when the evidence test reads them, then they say that tools still running after an abort are in RunHandle::residual(), which the caller drives or drops, and that dropping it or the handle drops them', () => {
    for (const path of ['rust/README.md', 'rust/core/README.md']) {
      const text = read(path).replace(/\s+/g, ' ')
      expect(text, path).toContain('RunHandle::residual()')
      expect(text, path).toMatch(/the caller drives or drops/)
      expect(text, path).toMatch(/dropping it, or the handle, drops them/)
    }
  })
})
