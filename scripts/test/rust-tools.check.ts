// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The planted tests of rs-check and rs-test that need the Rust toolchain: cargo, rustfmt, Clippy
// with rust/clippy.toml, and llvm-tools. The file name does not end in `.test.ts`, so `bun test`
// does not collect it in the Bun image, which has no toolchain; `scripts/ci-local.sh rs-check` runs
// it in the MSRV image, with the pinned Bun binary copied there by `install` (ADR 0018, section 8).
// Each test plants a workspace with path crates only, so cargo needs no registry and no network.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRustApi } from '../lib/api-rust.ts'
import { checkRust } from '../lib/rust-check.ts'
import { runRustTests } from '../lib/rust-test.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..')
const TIMEOUT = 180_000

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (path: string, content: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

const LIB = [
  '//! The planted core.',
  '#![forbid(unsafe_code)]',
  '#![deny(missing_docs)]',
  '',
  '/// Returns twice the value.',
  '///',
  '/// ```',
  '/// assert_eq!(lugos_core::double(2), 4);',
  '/// ```',
  'pub fn double(value: i32) -> i32 {',
  '    value * 2',
  '}',
  '',
].join('\n')

/**
 * A clean workspace with the crate `lugos-core` (edition 2024, rust-version 1.85, CECILL-C), the
 * repository's rust/clippy.toml, an integration test that may unwrap, and its lock file.
 */
function plantWorkspace(): void {
  root = mkdtempSync(join(tmpdir(), 'lugos-rs-check-'))
  put('rust/Cargo.toml', '[workspace]\nresolver = "3"\nmembers = ["core"]\n')
  copyFileSync(join(REPOSITORY, 'rust', 'clippy.toml'), join(root, 'rust', 'clippy.toml'))
  put(
    'rust/core/Cargo.toml',
    [
      '[package]',
      'name = "lugos-core"',
      'version = "0.1.0"',
      'edition = "2024"',
      'rust-version = "1.85"',
      'license = "CECILL-C"',
      '',
    ].join('\n'),
  )
  put('rust/core/src/lib.rs', LIB)
  put(
    'rust/core/tests/unit_double.rs',
    [
      '//! Tests of double.',
      '',
      '#[test]',
      'fn doubles_a_parsed_value() {',
      '    let value: i32 = "21".parse().unwrap();',
      '    assert_eq!(lugos_core::double(value), 42);',
      '}',
      '',
    ].join('\n'),
  )
  const lock = spawnSync('cargo', ['generate-lockfile', '--offline'], {
    cwd: join(root, 'rust'),
    encoding: 'utf8',
  })
  if (lock.status !== 0) throw new Error(`cargo generate-lockfile failed: ${lock.stderr}`)
}

/** The planted library with `body` added at its end. */
const withItem = (body: string) => `${LIB}${body}\n`

const reasons = async () =>
  (await checkRust(root)).violations.map(({ path, reason }) => `${path}: ${reason}`)

describe('rs-check', () => {
  it(
    'FR-LANG26: given a formatted, documented workspace with no unsafe and no unwrap outside tests, when rs-check runs, then rustfmt, Clippy and the doctests pass and the metadata is written',
    async () => {
      plantWorkspace()
      expect(await checkRust(root)).toEqual({ skipped: false, violations: [] })
      const metadata = JSON.parse(readFileSync(join(root, '.cache/rust/metadata.json'), 'utf8'))
      expect(metadata.packages.map((p: { name: string }) => p.name)).toEqual(['lugos-core'])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG26: given unsafe in a source file, when rs-check runs, then it fails naming the file and the rule',
    async () => {
      plantWorkspace()
      put(
        'rust/core/src/lib.rs',
        withItem(
          '/// Reads a value.\npub fn read(value: &i32) -> i32 {\n    unsafe { *(value as *const i32) }\n}',
        ).replace('#![forbid(unsafe_code)]\n', ''),
      )
      expect(await reasons()).toContainEqual(
        expect.stringMatching(/^rust\/core\/src\/lib\.rs:\d+: .*unsafe/),
      )
    },
    TIMEOUT,
  )

  it(
    'FR-LANG26: given an .unwrap() in a source file, when rs-check runs, then it fails naming the file and the rule, while the test file may unwrap',
    async () => {
      plantWorkspace()
      put(
        'rust/core/src/lib.rs',
        withItem(
          '/// Parses a value.\npub fn parse(text: &str) -> i32 {\n    text.parse().unwrap()\n}',
        ),
      )
      const found = await reasons()
      expect(found).toContainEqual(expect.stringMatching(/^rust\/core\/src\/lib\.rs:\d+: .*unwrap/))
      expect(found.filter((line) => line.includes('tests/unit_double.rs'))).toEqual([])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG26: given a public item without documentation, when rs-check runs, then it fails naming the file and the rule',
    async () => {
      plantWorkspace()
      put(
        'rust/core/src/lib.rs',
        withItem('pub fn triple(value: i32) -> i32 {\n    value * 3\n}').replace(
          '#![deny(missing_docs)]\n',
          '',
        ),
      )
      expect(await reasons()).toContainEqual(
        expect.stringMatching(/^rust\/core\/src\/lib\.rs:\d+: missing documentation/),
      )
    },
    TIMEOUT,
  )

  it(
    'FR-LANG26: given a file rustfmt would change and a failing doctest, when rs-check runs, then each fails',
    async () => {
      plantWorkspace()
      put('rust/core/src/lib.rs', LIB.replace('value * 2', 'value  *  2').replace('4);', '5);'))
      expect(await reasons()).toEqual([
        'rust/core/src/lib.rs:8: is not formatted as rustfmt formats it: run cargo fmt',
        'rust: cargo test --doc (the doctests) failed (exit 101)',
      ])
    },
    TIMEOUT,
  )

  for (const [form, item] of [
    [
      'use std::net::TcpStream',
      '/// A stream.\npub fn none() -> Option<std::net::TcpStream> {\n    use std::net::TcpStream;\n    None::<TcpStream>\n}',
    ],
    [
      'use std::{net::TcpStream}',
      '/// A stream.\n#[allow(unused_imports)]\npub fn none() -> bool {\n    use std::{net::TcpStream};\n    let stream: Option<TcpStream> = None;\n    stream.is_none()\n}',
    ],
    [
      '::std::net::UdpSocket::bind',
      '/// Binds.\npub fn bind() -> bool {\n    ::std::net::UdpSocket::bind("127.0.0.1:0").is_ok()\n}',
    ],
  ] as const) {
    it(
      `FR-LANG19: given ${form} in a source file, when rs-check runs, then Clippy's disallowed types and methods fail naming the file and the rule`,
      async () => {
        plantWorkspace()
        put('rust/core/src/lib.rs', withItem(item))
        expect(await reasons()).toContainEqual(
          expect.stringMatching(
            /^rust\/core\/src\/lib\.rs:\d+: use of a disallowed (?:type|method) `std::net::/,
          ),
        )
      },
      TIMEOUT,
    )
  }

  it(
    'FR-LANG37: given std::net::TcpStream in a Rust test, when rs-check runs, then Clippy fails naming the test file',
    async () => {
      plantWorkspace()
      put(
        'rust/core/tests/unit_net.rs',
        '//! A planted network use.\n\n#[test]\nfn connects() {\n    let stream: Option<std::net::TcpStream> = None;\n    assert!(stream.is_none());\n}\n',
      )
      expect(await reasons()).toContainEqual(
        expect.stringMatching(
          /^rust\/core\/tests\/unit_net\.rs:\d+: use of a disallowed type `std::net::TcpStream`/,
        ),
      )
    },
    TIMEOUT,
  )

  it('given no Rust workspace, when rs-check runs, then it has nothing to check', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-rs-check-'))
    expect(await checkRust(root)).toEqual({ skipped: true, violations: [] })
  })
})

describe('rs-test', () => {
  /** A test file that calls `double` only for small values, leaving its other branch unrun. */
  const plantHalfCovered = () => {
    plantWorkspace()
    put(
      'rust/core/src/lib.rs',
      withItem(
        [
          '/// Clamps the value.',
          'pub fn clamp(value: i32) -> i32 {',
          '    if value > 100 {',
          '        let high = value - 100;',
          '        let low = high / 2;',
          '        100 + low - low',
          '    } else {',
          '        value',
          '    }',
          '}',
        ].join('\n'),
      ),
    )
  }

  it(
    'FR-LANG27: given a crate whose tests pass and cover it, when rs-test runs with coverage, then it passes',
    async () => {
      plantWorkspace()
      expect(await runRustTests(root, { coverage: true })).toEqual({
        crates: ['core'],
        failures: [],
        skipped: false,
      })
    },
    TIMEOUT,
  )

  it(
    'FR-LANG27: given lugos-core below 90 % of lines and 85 % of regions, when rs-test runs with coverage, then each miss fails naming the crate',
    async () => {
      plantHalfCovered()
      const { failures } = await runRustTests(root, { coverage: true })
      expect(failures).toEqual([
        expect.stringMatching(/^rust\/core: line coverage [\d.]+ % is below 90 %$/),
        expect.stringMatching(/^rust\/core: region coverage [\d.]+ % is below 85 %$/),
      ])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG27: given a failing test, when rs-test runs with or without coverage, then it fails',
    async () => {
      plantWorkspace()
      put(
        'rust/core/tests/unit_double.rs',
        '#[test]\nfn wrong() {\n    assert_eq!(lugos_core::double(2), 5);\n}\n',
      )
      expect((await runRustTests(root, { coverage: false })).failures).toEqual([
        'rust: the tests failed (exit 101)',
      ])
      expect((await runRustTests(root, { coverage: true })).failures).toEqual([
        'rust: the tests failed (exit 101)',
      ])
    },
    TIMEOUT,
  )
})

describe('check-api over Rust', () => {
  it(
    'FR-LANG28: given api/rust/<name>.txt written from rustdoc JSON, when check-api runs, then the snapshot equals the generated one; when a public function signature is then changed, it fails naming the crate and the snapshot',
    async () => {
      plantWorkspace()
      expect(await checkRustApi(root, { update: true })).toEqual([])
      const snapshot = readFileSync(join(root, 'api/rust/core.txt'), 'utf8')
      expect(snapshot).toContain('pub fn lugos_core::double(value: i32) -> i32')
      expect(await checkRustApi(root)).toEqual([])
      put('rust/core/src/lib.rs', LIB.replace('double(value: i32)', 'double(value: i64)'))
      expect(await checkRustApi(root)).toEqual([
        {
          crate: 'lugos-core',
          snapshot: 'api/rust/core.txt',
          reason: expect.stringContaining('pub fn lugos_core::double(value: i64) -> i32'),
        },
      ])
    },
    TIMEOUT,
  )

  it(
    'FR-LANG28: given a #[doc(hidden)] module, when the snapshot is written, then none of its items is in it',
    async () => {
      plantWorkspace()
      put(
        'rust/core/src/lib.rs',
        withItem('#[doc(hidden)]\npub mod machine {\n    /// Hidden.\n    pub fn step() {}\n}'),
      )
      expect(await checkRustApi(root, { update: true })).toEqual([])
      expect(readFileSync(join(root, 'api/rust/core.txt'), 'utf8')).not.toContain('step')
    },
    TIMEOUT,
  )
})
