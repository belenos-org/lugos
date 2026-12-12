// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG34 (ADR 0018, sections 8 and 11; D1): the licence allow-list holds over the Rust tree, read
// from the `cargo metadata` output, with the name deny-list of async runtimes and network crates,
// the crates ADR 0018 §11 approves, and the one-row exception for `unicode-ident`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isLicenceAllowed, LICENCE_EXCEPTIONS } from '../lib/licences.ts'
import {
  type CargoPackage,
  cargoPackages,
  checkRustLicences,
  DENIED_CRATES,
  readCargoMetadata,
} from '../lib/licences-rust.ts'

const REGISTRY = 'registry+https://github.com/rust-lang/crates.io-index'

const crate = (fields: Partial<CargoPackage> & { name: string }): CargoPackage => ({
  version: '1.0.0',
  license: 'MIT OR Apache-2.0',
  source: REGISTRY,
  ...fields,
})

/** The approved tree of ADR 0018 §11, as `cargo metadata` would list it, with a workspace member. */
const APPROVED_TREE: CargoPackage[] = [
  crate({ name: 'lugos-core', version: '0.1.0', license: 'CECILL-C', source: null }),
  crate({ name: 'serde', version: '1.0.229' }),
  crate({ name: 'serde_core', version: '1.0.229' }),
  crate({ name: 'serde_derive', version: '1.0.229' }),
  crate({ name: 'proc-macro2', version: '1.0.103' }),
  crate({ name: 'quote', version: '1.0.42' }),
  crate({ name: 'syn', version: '2.0.111' }),
  crate({
    name: 'unicode-ident',
    version: '1.0.22',
    license: '(MIT OR Apache-2.0) AND Unicode-3.0',
  }),
  crate({ name: 'serde_json', version: '1.0.154' }),
  crate({ name: 'itoa', version: '1.0.15' }),
  crate({ name: 'zmij', version: '1.0.0', license: 'MIT' }),
  crate({ name: 'memchr', version: '2.7.6', license: 'Unlicense OR MIT' }),
  crate({ name: 'futures', version: '0.3.34' }),
  crate({ name: 'futures-executor', version: '0.3.34' }),
  crate({ name: 'pin-project-lite', version: '0.2.16', license: 'Apache-2.0 OR MIT' }),
  crate({ name: 'slab', version: '0.4.11', license: 'MIT' }),
]

describe('reading the cargo metadata output', () => {
  it('lists every package with its name, version, licence field and source', () => {
    const metadata = {
      packages: [
        { name: 'lugos-core', version: '0.1.0', license: 'CECILL-C', source: null, id: 'x' },
        { name: 'serde', version: '1.0.229', license: 'MIT OR Apache-2.0', source: REGISTRY },
        { name: 'nolicence', version: '0.1.0', license: null, source: REGISTRY },
      ],
      workspace_members: ['x'],
      version: 1,
    }
    expect(cargoPackages(metadata)).toEqual([
      { name: 'lugos-core', version: '0.1.0', license: 'CECILL-C', source: null },
      { name: 'serde', version: '1.0.229', license: 'MIT OR Apache-2.0', source: REGISTRY },
      { name: 'nolicence', version: '0.1.0', license: null, source: REGISTRY },
    ])
  })

  it('refuses an output that is not cargo metadata', () => {
    expect(() => cargoPackages({ packages: 'none' })).toThrow('cargo metadata')
  })
})

describe('the exception table (D1)', () => {
  it('FR-LANG34: holds two rows, unicode-ident with Unicode-3.0 and PyPI’s typing-extensions with PSF-2.0, and leaves the shared allow-list unchanged', () => {
    expect(LICENCE_EXCEPTIONS).toEqual([
      expect.objectContaining({
        ecosystem: 'cargo',
        name: 'unicode-ident',
        licence: 'Unicode-3.0',
      }),
      // The maintainer's exception of 12 Dec (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
      expect.objectContaining({
        ecosystem: 'pypi',
        name: 'typing-extensions',
        licence: 'PSF-2.0',
      }),
    ])
    expect(isLicenceAllowed('PSF-2.0')).toBe(false)
    expect(isLicenceAllowed('Unicode-3.0')).toBe(false)
    expect(isLicenceAllowed('(MIT OR Apache-2.0) AND Unicode-3.0')).toBe(false)
  })
})

describe('checkRustLicences', () => {
  it('FR-LANG34: given the approved crates, unicode-ident under (MIT OR Apache-2.0) AND Unicode-3.0 included, when the licence check runs, then they pass', () => {
    expect(checkRustLicences(APPROVED_TREE)).toEqual([])
  })

  it('FR-LANG34: given regex at its approved version with its own dependencies (the maintainer, 5 Dec), when the licence check runs, then they pass, and regex at another version fails', () => {
    const regexTree = [
      crate({ name: 'regex-automata', version: '0.4.19' }),
      crate({ name: 'regex-syntax', version: '0.8.12' }),
      crate({ name: 'aho-corasick', version: '1.1.5', license: 'Unlicense OR MIT' }),
    ]
    expect(
      checkRustLicences([
        ...APPROVED_TREE,
        crate({ name: 'regex', version: '1.13.2' }),
        ...regexTree,
      ]),
    ).toEqual([])
    expect(
      checkRustLicences([
        ...APPROVED_TREE,
        crate({ name: 'regex', version: '1.13.1' }),
        ...regexTree,
      ]),
    ).toEqual([
      {
        package: 'regex',
        version: '1.13.1',
        reason:
          'is approved at version 1.13.2 only (ADR 0018, section 11): a change needs the maintainer',
      },
    ])
  })

  it('FR-LANG34: given unicode-normalization 0.1.25 with tinyvec, then 0.1.26 (whose licence adds Unicode-3.0), when the licence check runs, then 0.1.25 passes and 0.1.26 fails naming the approved version', () => {
    const tinyvec = crate({
      name: 'tinyvec',
      version: '1.13.3',
      license: 'Zlib OR Apache-2.0 OR MIT',
    })
    expect(
      checkRustLicences([
        ...APPROVED_TREE,
        crate({ name: 'unicode-normalization', version: '0.1.25' }),
        tinyvec,
      ]),
    ).toEqual([])
    expect(
      checkRustLicences([
        ...APPROVED_TREE,
        crate({ name: 'unicode-normalization', version: '0.1.26' }),
        tinyvec,
      ]),
    ).toEqual([
      {
        package: 'unicode-normalization',
        version: '0.1.26',
        reason:
          'is approved at version 0.1.25 only (ADR 0018, section 11): a change needs the maintainer',
      },
    ])
  })

  it('FR-LANG34: given an approved crate licensed MPL-2.0, one licensed MIT AND MPL-2.0 and one with no licence field, when the licence check runs, then each fails naming the crate, its version and the rule', () => {
    const tree = [
      ...APPROVED_TREE.filter(({ name }) => !['memchr', 'itoa', 'slab'].includes(name)),
      crate({ name: 'memchr', version: '2.7.6', license: 'MPL-2.0' }),
      crate({ name: 'itoa', version: '1.0.15', license: 'MIT AND MPL-2.0' }),
      crate({ name: 'slab', version: '0.4.11', license: null }),
    ]
    expect(checkRustLicences(tree)).toEqual([
      {
        package: 'memchr',
        version: '2.7.6',
        reason: 'licence "MPL-2.0" is not in the allow-list',
      },
      {
        package: 'itoa',
        version: '1.0.15',
        reason: 'licence "MIT AND MPL-2.0" is not in the allow-list',
      },
      {
        package: 'slab',
        version: '0.4.11',
        reason: 'has no SPDX licence field (a license-file alone is not enough)',
      },
    ])
  })

  it('FR-LANG34: given tokio and the other async runtimes and network crates of the deny-list, when the licence check runs, then each fails by name whatever its licence', () => {
    expect(DENIED_CRATES).toEqual([
      'tokio',
      'async-std',
      'smol',
      'mio',
      'hyper',
      'reqwest',
      'ureq',
      'socket2',
    ])
    const tree = [...APPROVED_TREE, crate({ name: 'tokio', version: '1.48.0', license: 'MIT' })]
    expect(checkRustLicences(tree)).toEqual([
      {
        package: 'tokio',
        version: '1.48.0',
        reason:
          'is on the deny-list of async runtimes and network crates: lugos chooses no runtime and opens no socket (ADR 0018, sections 7 and 8)',
      },
    ])
  })

  it('FR-LANG34: given a crate other than unicode-ident licensed with Unicode-3.0, and unicode-ident under another licence, when the licence check runs, then each fails', () => {
    const tree = [
      ...APPROVED_TREE.filter(({ name }) => !['slab', 'unicode-ident'].includes(name)),
      crate({ name: 'slab', version: '0.4.11', license: 'MIT AND Unicode-3.0' }),
      crate({ name: 'unicode-ident', version: '1.0.22', license: 'MPL-2.0 AND Unicode-3.0' }),
    ]
    expect(checkRustLicences(tree)).toEqual([
      {
        package: 'slab',
        version: '0.4.11',
        reason: 'licence "MIT AND Unicode-3.0" is not in the allow-list',
      },
      {
        package: 'unicode-ident',
        version: '1.0.22',
        reason: 'licence "MPL-2.0 AND Unicode-3.0" is not in the allow-list',
      },
    ])
  })

  it('FR-LANG34: given a registry crate ADR 0018 §11 does not name, and a direct dependency at another version than the approved one, when the licence check runs, then each fails and stops the work for the maintainer', () => {
    const tree = [
      ...APPROVED_TREE.filter(({ name }) => name !== 'serde'),
      crate({ name: 'serde', version: '1.0.228' }),
      crate({ name: 'pin-utils', version: '0.1.0' }),
    ]
    expect(checkRustLicences(tree)).toEqual([
      {
        package: 'serde',
        version: '1.0.228',
        reason:
          'is approved at version 1.0.229 only (ADR 0018, section 11): a change needs the maintainer',
      },
      {
        package: 'pin-utils',
        version: '0.1.0',
        reason:
          'is not among the crates ADR 0018 §11 approves: a new crate needs the maintainer (AGENTS.md)',
      },
    ])
  })
})

describe('readCargoMetadata', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  it('FR-LANG34: given no Rust workspace, when the licence check reads the tree, then it has no crate to check', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licences-rs-'))
    put('rust/clippy.toml', 'disallowed-types = []\n')
    expect(await readCargoMetadata(root)).toEqual({ packages: [], problem: null })
  })

  it('FR-LANG34: given a Rust workspace whose metadata install did not write, when the licence check reads the tree, then it fails', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licences-rs-'))
    put('rust/Cargo.toml', '[workspace]\nmembers = ["core"]\n')
    expect(await readCargoMetadata(root)).toEqual({
      packages: [],
      problem: '.cache/rust/metadata.json is missing: run scripts/ci-local.sh install',
    })
  })

  it('FR-LANG34: given a Rust workspace and its metadata, when the licence check reads the tree, then it lists the packages', async () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-licences-rs-'))
    put('rust/Cargo.toml', '[workspace]\nmembers = ["core"]\n')
    put(
      '.cache/rust/metadata.json',
      JSON.stringify({
        packages: [{ name: 'lugos-core', version: '0.1.0', license: 'CECILL-C', source: null }],
      }),
    )
    expect(await readCargoMetadata(root)).toEqual({
      packages: [{ name: 'lugos-core', version: '0.1.0', license: 'CECILL-C', source: null }],
      problem: null,
    })
  })
})

describe('the repository', () => {
  it('FR-LANG34: given the Rust tree as install left it, when the licence check runs, then the real tree passes', async () => {
    const { packages, problem } = await readCargoMetadata(join(import.meta.dirname, '..', '..'))
    expect(problem).toBeNull()
    expect(checkRustLicences(packages)).toEqual([])
  })
})
