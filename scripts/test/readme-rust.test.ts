// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG41 (Rust part): `rust/README.md` and a README per crate. Each crate README is its crate's
// documentation (`#![doc = include_str!("../README.md")]`), so `cargo test --doc` in rs-check runs
// its `rust` blocks; this test reads what each one states.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { presentWave3 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** The crates of the Rust workspace, from the `members` list of `rust/Cargo.toml`. */
const workspaceMembers = (manifest: string): string[] => {
  const list = /^members\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1] ?? ''
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string)
}
const CRATES = workspaceMembers(read('rust/Cargo.toml'))

/** The level-2 headings of a Markdown text. */
const headings = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())

describe('the Rust READMEs', () => {
  it('FR-LANG41: given the Rust workspace, when the evidence test lists its crates, then it finds all eight members of rust/Cargo.toml', () => {
    // With each wave-3 crate whose directory exists (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    expect([...CRATES].sort()).toEqual(
      [
        ...['core', 'evals', 'hitl', 'otel', 'provider-http', 'rag', 'testing', 'tools'],
        ...presentWave3(ROOT, 'rust'),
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
      const install = text.split('## Install')[1]?.split('\n## ')[0] ?? ''
      expect(install, path).toMatch(new RegExp(`cargo add (?:--dev )?lugos-${crate}\\b`))
      expect(install, path).not.toMatch(/TBD|not published|working names/i)
      expect(text, path).toMatch(/```rust\n/)
      expect(read(`rust/${crate}/src/lib.rs`), path).toContain(
        '#![doc = include_str!("../README.md")]',
      )
    }
    expect(missing).toEqual([])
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
