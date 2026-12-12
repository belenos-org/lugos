// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG38 (ADR 0018, section 9): the size report covers the Rust crates with their own counting
// rules and targets, and the TypeScript report stays as it was.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatSizes, measureWorkspace, SIZE_TARGETS } from '../lib/size.ts'
import {
  countRustCodeLines,
  formatLanguageSizes,
  measureRust,
  SIZE_TARGETS_RS,
} from '../lib/size-languages.ts'

describe('countRustCodeLines', () => {
  it('skips blank lines, line comments, documentation comments and block comments, nested ones included', () => {
    const source = [
      '// SPDX-License-Identifier: CECILL-C',
      '//! Crate documentation.',
      '',
      '/// Item documentation.',
      'pub fn double(value: i32) -> i32 { // a trailing comment does not hide code',
      '    /* a block',
      '       /* nested */',
      '       still a comment */',
      '    value * 2 /* inline */',
      '}',
      '/** Outer block documentation. */',
      '/*! Inner block documentation. */',
      'const A: i32 = 1; /* opens',
      '   and closes */ const B: i32 = 2;',
      '',
    ].join('\n')
    // pub fn, value * 2, }, const A, const B
    expect(countRustCodeLines(source)).toBe(5)
  })

  it('does not take // or /* inside a string for a comment, and counts every line of a string', () => {
    const source = [
      'const URL: &str = "http://example.invalid/*x";',
      'const RAW: &str = r#"a "quoted" // line',
      '',
      '/* not a comment */"#;',
      'const ESCAPED: &str = "a \\" // still the string";',
      "const QUOTE: char = '\"';",
      "fn first<'a>(x: &'a str) -> &'a str { x } // lifetimes are not characters",
      "const SLASH: char = '/'; // b'/' too",
    ].join('\n')
    expect(countRustCodeLines(source)).toBe(8)
  })
})

describe('Rust size report', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-size-rs-'))
    put('packages/core/package.json', JSON.stringify({ name: '@lugos/core', files: ['src'] }))
    put('packages/core/src/index.ts', 'export const a = 1\n')
    put('rust/Cargo.toml', '[workspace]\nmembers = ["core", "tools"]\n')
    put('rust/core/Cargo.toml', '[package]\nname = "lugos-core"\nversion = "0.1.0"\n')
    put('rust/core/src/lib.rs', '//! Core.\n\nmod domain;\npub use domain::A;\n')
    put('rust/core/src/domain/mod.rs', '/// A.\npub const A: i32 = 1;\n#[cfg(test)]\nmod tests;\n')
    put('rust/core/src/domain/tests.rs', '#[test]\nfn a() {\n    assert_eq!(super::A, 1);\n}\n')
    put('rust/core/tests/acceptance_run.rs', '#[test]\nfn run() {}\n')
    put('rust/core/README.md', '```rust\nlet x = 1;\n```\n')
    put('rust/tools/Cargo.toml', '[package]\nname = "lugos-tools"\n')
    put('rust/tools/src/lib.rs', 'pub fn a() {}\npub fn b() {}\npub fn c() {}\n')
    put('rust/target/debug/build/x/out/generated.rs', 'pub const X: u8 = 1;\n')
  }

  it('FR-LANG38: given Rust crates, when the size report runs, then each is reported with its non-test lines and its target from SIZE_TARGETS_RS, tests/ and tests.rs excluded', async () => {
    plant()

    const sizes = await measureRust(root, { core: 5, tools: 850 })

    expect(sizes).toEqual([
      { language: 'rust', name: 'lugos-core', directory: 'core', lines: 5, target: 5 },
      { language: 'rust', name: 'lugos-tools', directory: 'tools', lines: 3, target: 850 },
    ])
    expect(formatLanguageSizes(sizes)).toEqual({
      report: [
        'rust lugos-core: 5 non-test lines (target 5)',
        'rust lugos-tools: 3 non-test lines (target 850)',
      ],
      warnings: [],
    })
  })

  it('FR-LANG38: given a Rust crate planted above its target, when the size report runs, then it gets the over-target warning', async () => {
    plant()

    const { warnings } = formatLanguageSizes(await measureRust(root, { core: 4 }))

    expect(warnings).toEqual([
      'rust lugos-core has 5 non-test lines, above its target of 4 (NFR-3)',
    ])
  })

  it('FR-LANG38: given a tree with Rust crates, when the TypeScript sizes are measured, then they are exactly those of the tree without them', async () => {
    plant()
    const withRust = formatSizes(await measureWorkspace(root, SIZE_TARGETS))
    rmSync(join(root, 'rust'), { recursive: true })

    expect(withRust).toEqual(formatSizes(await measureWorkspace(root, SIZE_TARGETS)))
  })

  it('FR-LANG38: the Rust targets are the maintainer’s D5 numbers for wave 1, with the core row of the D1-yes branch, and his wave-2 numbers of 5 Dec, rag raised on 6 Dec (FR-LANG30)', () => {
    // Wave 3 beside them, and testing raised to 3,800 for its generic shapes, the maintainer's
    // Q3 of 7 Dec (amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved").
    // Core raised to 4,200 and context to 500 for the media port, the maintainer's Q2 of 10 Dec
    // (amended in M21 T1, ADR 0026 §11; decisions, 10 Dec, "Maintainer: M21 approved").
    const wave3 = { testing: 3800, context: 500, models: 720, governance: 2300 }
    // Rust's wave 4, registered whole by T1, and the core raised to 4,230 for the moved HTTP
    // transport, the maintainer's Q4 of 11 Dec (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    const wave4 = { mcp: 1600, a2a: 1250 }
    // Wave 5, the maintainer's Q3 of 12 Dec (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    const wave5 = { 'ag-ui': 2100, axum: 350 }
    expect(SIZE_TARGETS_RS).toEqual({
      ...{
        core: 4230,
        testing: 3650,
        'provider-http': 2800,
        tools: 850,
        hitl: 2300,
        rag: 1000,
        evals: 2450,
        otel: 1250,
      },
      ...wave3,
      ...wave4,
      ...wave5,
    })
  })
})
