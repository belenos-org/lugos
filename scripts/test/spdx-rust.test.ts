// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG35 (ADR 0018, section 8): every Rust file carries the SPDX header lines, every Cargo.toml
// declares CECILL-C, and every crate ships byte-identical licence copies; `target/` and the
// caches, which git ignores, are skipped.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkCargoManifest,
  checkRustLicenceCopies,
  checkRustSource,
  RS_COPYRIGHT_HEADER,
  RS_SPDX_HEADER,
  scanRustTree,
} from '../lib/spdx-languages.ts'

const HEADER = `${RS_COPYRIGHT_HEADER}\n${RS_SPDX_HEADER}\n`
const TOML_HEADER =
  '# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors\n# SPDX-License-Identifier: CECILL-C\n'
const CRATE_MANIFEST = [
  TOML_HEADER,
  '[package]',
  'name = "lugos-core"',
  'version = "0.1.0"',
  'edition = "2024"',
  'rust-version = "1.85"',
  'license = "CECILL-C"',
  '',
].join('\n')
const WORKSPACE_MANIFEST = [
  TOML_HEADER,
  '[workspace]',
  'resolver = "3"',
  'members = ["core"]',
  '',
  '[workspace.package]',
  'license = "CECILL-C"',
  '',
].join('\n')
const IGNORED = ['.cache/', 'rust/target/']

describe('Rust SPDX headers', () => {
  it('accepts the two header lines before the crate documentation', () => {
    expect(checkRustSource('a.rs', `${HEADER}//! The core.\n`)).toBeNull()
  })

  it('refuses a file with only the licence line, the lines swapped, or Python comments', () => {
    expect(checkRustSource('a.rs', `${RS_SPDX_HEADER}\n`)?.path).toBe('a.rs')
    expect(checkRustSource('a.rs', `${RS_SPDX_HEADER}\n${RS_COPYRIGHT_HEADER}\n`)).not.toBeNull()
    expect(checkRustSource('a.rs', TOML_HEADER)).not.toBeNull()
  })

  it('reads the licence of a crate in [package] and of a workspace in [workspace.package]', () => {
    expect(checkCargoManifest('c.toml', CRATE_MANIFEST)).toBeNull()
    expect(checkCargoManifest('w.toml', WORKSPACE_MANIFEST)).toBeNull()
    expect(checkCargoManifest('c.toml', '[package]\nlicense = "MIT"\n')?.reason).toBe(
      'must declare license = "CECILL-C" in [package]',
    )
    expect(checkCargoManifest('c.toml', '[package]\nlicense.workspace = true\n')).not.toBeNull()
    expect(checkCargoManifest('w.toml', '[workspace]\nmembers = []\n')?.reason).toBe(
      'must declare license = "CECILL-C" in [workspace.package]',
    )
  })
})

describe('the Rust tree', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string | Buffer) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-spdx-rs-'))
    put('LICENSE', 'CeCILL-C text\n')
    put('LICENSE.fr', 'Texte CeCILL-C\n')
    put('rust/Cargo.toml', WORKSPACE_MANIFEST)
    put('rust/core/Cargo.toml', CRATE_MANIFEST)
    put('rust/core/LICENSE', 'CeCILL-C text\n')
    put('rust/core/LICENSE.fr', 'Texte CeCILL-C\n')
    put('rust/core/src/lib.rs', `${HEADER}//! The core.\n`)
    put('rust/core/src/domain/tests.rs', `${HEADER}\n#[test]\nfn t() {}\n`)
    put('rust/core/tests/acceptance_run.rs', HEADER)
    // Git-ignored: build output and the cargo cache's third-party sources are never distributed.
    put('rust/target/debug/build/x/out/generated.rs', 'pub const X: u8 = 1;\n')
    put('.cache/cargo/registry/src/serde-1.0.229/src/lib.rs', '//! serde\n')
    put('.cache/cargo/registry/src/serde-1.0.229/Cargo.toml', '[package]\nlicense = "MIT"\n')
  }

  const scan = async () => [
    ...(await scanRustTree(root, IGNORED)),
    ...(await checkRustLicenceCopies(root)),
  ]

  it('FR-LANG35: given every Rust file with its header, every Cargo.toml in CECILL-C and the licence copies, when check-spdx runs, then it passes with target/ and the caches skipped', async () => {
    plant()
    expect(await scan()).toEqual([])
  })

  it('FR-LANG35: given a Rust source and a test file without the header, when check-spdx runs, then each fails naming the file', async () => {
    plant()
    put('rust/core/src/domain/events.rs', '//! Events.\n')
    put('rust/core/tests/unit_events.rs', `${RS_SPDX_HEADER}\n`)
    expect((await scan()).map(({ path }) => path)).toEqual([
      'rust/core/src/domain/events.rs',
      'rust/core/tests/unit_events.rs',
    ])
  })

  it('FR-LANG35: given a crate manifest with another licence, when check-spdx runs, then it fails naming the file', async () => {
    plant()
    put('rust/core/Cargo.toml', CRATE_MANIFEST.replace('"CECILL-C"', '"MIT OR Apache-2.0"'))
    expect(await scan()).toEqual([
      { path: 'rust/core/Cargo.toml', reason: 'must declare license = "CECILL-C" in [package]' },
    ])
  })

  it('FR-LANG35: given a licence copy that differs and one missing, when check-spdx runs, then each fails naming the file', async () => {
    plant()
    put('rust/core/LICENSE', 'Modified text\n')
    put('rust/tools/Cargo.toml', CRATE_MANIFEST.replace('lugos-core', 'lugos-tools'))
    put('rust/tools/LICENSE', 'CeCILL-C text\n')
    expect(await scan()).toEqual([
      { path: 'rust/core/LICENSE', reason: 'differs from the root LICENSE: copy it again' },
      { path: 'rust/tools/LICENSE.fr', reason: 'is missing: copy LICENSE.fr from the root' },
    ])
  })
})
