// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG44 (Rust part): every item a crate's `lib.rs` re-exports with `pub use` is used by a Rust
// usage test (`tests/usage_*.rs` of any crate) or excluded with a reason in that crate's
// `tests/usage/exclusions.json`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRustUsage, rustExports, rustUses } from '../lib/usage-rust.ts'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

function plant(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'lugos-usage-rust-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const manifest = (name: string) => `[package]\nname = "${name}"\n`

describe('rustExports', () => {
  it('lists the names of every pub use of lib.rs, nested groups and renames included, and skips private uses, comments and the doc(hidden) modules', () => {
    const source = [
      '//! pub use nothing::Here;',
      'mod domain;',
      'use std::sync::Arc;',
      'pub use domain::{Alpha, nested::{Beta, gamma}, Delta as Renamed};',
      'pub use runtime::Epsilon;',
      '#[doc(hidden)]',
      'pub mod machine {',
      '    pub use crate::domain::Hidden;',
      '}',
    ].join('\n')
    expect(rustExports(source)).toEqual(['Alpha', 'Beta', 'Epsilon', 'Renamed', 'gamma'])
  })
})

describe('rustUses', () => {
  it('counts an imported name used outside its use statement, a renamed import by its local name, an item reached through a path, and an enum variant as its enum', () => {
    const source = [
      'use lugos_core::{Alpha, Beta, Gamma as G, Delta::{self}};',
      'use lugos_core::Epsilon::Variant;',
      'use std::sync::Arc;',
      '// Beta in a comment is not a use',
      'fn main() { let _ = Alpha::new(); let _ = G; let _ = lugos_testing::canonical(&x);',
      '  let _ = Variant; let _ = "Beta"; let _: Delta = todo(); }',
    ].join('\n')
    expect(rustUses(source)).toEqual(
      new Map([
        ['lugos_core', new Set(['Alpha', 'Delta', 'Epsilon', 'Gamma'])],
        ['lugos_testing', new Set(['canonical'])],
      ]),
    )
  })
})

describe('checkRustUsage', () => {
  it('FR-LANG44: given a crate pub use item used by no usage test and not excluded, when check-usage runs, then it fails naming the crate and the name; a used item, an item used by another crate usage test and an excluded item pass', () => {
    const path = plant({
      'rust/core/Cargo.toml': manifest('lugos-core'),
      'rust/core/src/lib.rs': 'pub use a::{Used, Unused, Elsewhere, Excluded};\n',
      'rust/core/tests/usage_one.rs': 'use lugos_core::Used;\nfn f() { Used; }\n',
      'rust/core/tests/unit_two.rs': 'use lugos_core::Unused;\nfn f() { Unused; }\n',
      'rust/core/tests/usage/exclusions.json': JSON.stringify({ Excluded: 'A reason.' }),
      'rust/testing/Cargo.toml': manifest('lugos-testing'),
      'rust/testing/src/lib.rs': 'pub use b::Helper;\n',
      'rust/testing/tests/usage_three.rs':
        'use lugos_core::Elsewhere;\nfn f() { Elsewhere; lugos_testing::Helper; }\n',
    })
    const result = checkRustUsage(path)
    expect(result.ok).toBe(false)
    expect(result.coverage).toEqual([
      {
        crate: 'lugos-core',
        used: ['Elsewhere', 'Used'],
        excluded: [{ name: 'Excluded', reason: 'A reason.' }],
        missing: ['Unused'],
      },
      { crate: 'lugos-testing', used: ['Helper'], excluded: [], missing: [] },
    ])
    expect(result.problems).toEqual([
      'rust/core/src/lib.rs: lugos-core re-exports Unused, which no Rust usage test uses and rust/core/tests/usage/exclusions.json does not exclude with a reason',
    ])
  })

  it('given an exclusion with an empty reason, when check-usage runs, then the name is still missing', () => {
    const path = plant({
      'rust/tools/Cargo.toml': manifest('lugos-tools'),
      'rust/tools/src/lib.rs': 'pub use a::Thing;\n',
      'rust/tools/tests/usage/exclusions.json': JSON.stringify({ Thing: ' ' }),
    })
    expect(checkRustUsage(path).coverage[0]?.missing).toEqual(['Thing'])
  })

  it('FR-LANG44: given the real tree, when check-usage runs over Rust, then every re-exported item of the four crates is used by a usage test or excluded with a reason', () => {
    const root = join(import.meta.dirname, '../..')
    const result = checkRustUsage(root)
    expect(result.problems).toEqual([])
    // Every crate of the workspace is checked: the four of wave 1, and those of wave 2 as they
    // come (M15 T21c1), read from the folders holding a crate root.
    const crates = readdirSync(join(root, 'rust'), { withFileTypes: true })
      .filter((entry) => existsSync(join(root, 'rust', entry.name, 'src/lib.rs')))
      .map((entry) => `lugos-${entry.name}`)
      .sort()
    expect(crates).toEqual(
      expect.arrayContaining(['lugos-core', 'lugos-provider-http', 'lugos-testing', 'lugos-tools']),
    )
    expect(result.coverage.map((row) => row.crate)).toEqual(crates)
  })
})
