// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The CycloneDX 1.6 SBOMs of the Python distributions and the Rust crates (ADR 0018, amendment of
// 2026-12-08): from python/uv.lock and from the `cargo metadata` output install writes.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkCrateClosureLicences } from '../lib/licences-rust.ts'
import { presentRustWave4, presentWave5 } from '../lib/parity.ts'
import { crateSbomProblems } from '../lib/rs-pack.ts'
import type { Closure } from '../lib/sbom.ts'
import {
  type CargoMetadata,
  cargoMembers,
  parseUvLock,
  pythonClosure,
  RUST_RESOLVE_NOTE,
  rustClosure,
  wheelSbomProblems,
} from '../lib/sbom-ports.ts'
import { checkAgainst } from './schema-excerpt.ts'

const REPOSITORY = join(import.meta.dirname, '..', '..')
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8'))

/** The vendored excerpt, with the 1.6 `metadata.properties` and `property` definitions added. */
const excerpt = (() => {
  const base = fixture('cyclonedx-1.6-excerpt.json')
  const extra = fixture('cyclonedx-1.6-property.json')
  base.definitions.metadata.properties.properties = extra.metadataProperties
  base.definitions.property = extra.property
  return base
})()

const runSbom = (...args: string[]) =>
  spawnSync(process.execPath, ['scripts/sbom.ts', ...args], {
    cwd: REPOSITORY,
    encoding: 'utf8',
  })

type Bom = {
  metadata: {
    component: { name: string; version: string; purl: string }
    properties?: { name: string; value: string }[]
  }
  components: Array<{
    name: string
    version: string
    purl: string
    licenses?: Array<{ license?: { id?: string }; expression?: string }>
  }>
  dependencies: Array<{ ref: string; dependsOn?: string[] }>
}

const licenceOf = (component: Bom['components'][number]) =>
  component.licenses?.[0]?.license?.id ?? component.licenses?.[0]?.expression

/** The version of the Rust workspace's crates, from `[workspace.package]`. */
const WORKSPACE_VERSION =
  /\[workspace\.package\]\nversion = "([^"]+)"/.exec(
    readFileSync(join(import.meta.dirname, '../../rust/Cargo.toml'), 'utf8'),
  )?.[1] ?? ''
/**
 * The version of the Python distributions, which move in lockstep, from lugos-core's manifest
 * (amended on 11 Dec, decisions "Maintainer: lugos-9tm.12 version window and lugos-9tm.18 Rust
 * testing tripwire": between releases the tree carries a pre-release, such as 0.2.0.dev0).
 */
const PYTHON_VERSION =
  /^version = "([^"]+)"/m.exec(
    readFileSync(join(import.meta.dirname, '../../python/core/pyproject.toml'), 'utf8'),
  )?.[1] ?? ''

describe('Python SBOMs, from python/uv.lock', () => {
  it('given uv.lock, when sbom.ts --python runs twice for lugos-governance, then both outputs are identical, timestamp-free, valid, and list lugos-core and lugos-hitl with their licence and graph', () => {
    const first = runSbom('--python', 'lugos-governance')
    const second = runSbom('--python', 'lugos-governance')
    expect(first.stderr).toBe('')
    expect(first.status).toBe(0)
    expect(second.stdout).toBe(first.stdout)
    expect(first.stdout).not.toMatch(/timestamp|serialNumber/)

    const bom: Bom = JSON.parse(first.stdout)
    const v = PYTHON_VERSION
    expect(v).toMatch(/^\d+\.\d+\.\d+(\.dev\d+)?$/)
    expect(checkAgainst(excerpt, bom)).toEqual([])
    expect(bom.metadata.component).toMatchObject({
      name: 'lugos-governance',
      version: v,
      purl: `pkg:pypi/lugos-governance@${v}`,
    })
    expect(bom.components.map((c) => [c.name, c.version, c.purl, licenceOf(c)])).toEqual([
      ['lugos-core', v, `pkg:pypi/lugos-core@${v}`, 'CECILL-C'],
      ['lugos-hitl', v, `pkg:pypi/lugos-hitl@${v}`, 'CECILL-C'],
    ])
    expect(bom.dependencies).toEqual([
      {
        ref: `pkg:pypi/lugos-governance@${v}`,
        dependsOn: [`pkg:pypi/lugos-core@${v}`, `pkg:pypi/lugos-hitl@${v}`],
      },
      { ref: `pkg:pypi/lugos-core@${v}`, dependsOn: [] },
      { ref: `pkg:pypi/lugos-hitl@${v}`, dependsOn: [`pkg:pypi/lugos-core@${v}`] },
    ])
  })

  it('follows dependencies only, never a dependency group or an extra, and takes the version uv names when two are locked', () => {
    const packages = parseUvLock(`version = 1

[[package]]
name = "lugos-a"
version = "0.1.0"
source = { editable = "a" }
dependencies = [
    { name = "Some_Lib", version = "2.0.0" },
]

[package.optional-dependencies]
extra = [
    { name = "extra-lib" },
]

[package.dev-dependencies]
dev = [
    { name = "coverage" },
]

[[package]]
name = "some-lib"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "some-lib"
version = "2.0.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "leaf", marker = "python_full_version < '3.12'" },
]
wheels = [
    { url = "https://example.invalid/some_lib-2.0.0-py3-none-any.whl", hash = "sha256:00", size = 1 },
]

[[package]]
name = "leaf"
version = "3.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "coverage"
version = "7.0.0"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "extra-lib"
version = "1.0.0"
source = { registry = "https://pypi.org/simple" }
`)
    const closure = pythonClosure(packages, 'lugos-a', (name) =>
      name === 'leaf' ? 'MIT' : 'BSD-3-Clause',
    )
    expect(closure.root).toMatchObject({ name: 'lugos-a', dependsOn: ['pkg:pypi/some-lib@2.0.0'] })
    expect(
      closure.components.map((c) => `${c.purl} ${c.licence} ${c.dependsOn.join(' ')}`),
    ).toEqual([
      'pkg:pypi/leaf@3.0.0 MIT ',
      'pkg:pypi/some-lib@2.0.0 BSD-3-Clause pkg:pypi/leaf@3.0.0',
    ])
  })
})

const METADATA = join(REPOSITORY, '.cache', 'rust', 'metadata-all-features.json')

describe.skipIf(!existsSync(METADATA))('Rust SBOMs, from cargo metadata', () => {
  const metadata: CargoMetadata = existsSync(METADATA)
    ? JSON.parse(readFileSync(METADATA, 'utf8'))
    : ({} as CargoMetadata)

  it('given the metadata install writes, when sbom.ts --rust runs twice for lugos-governance, then both outputs are identical, valid, and list its normal closure with licence expressions and the resolve note', () => {
    const first = runSbom('--rust', 'lugos-governance')
    const second = runSbom('--rust', 'lugos-governance')
    expect(first.stderr).toBe('')
    expect(first.status).toBe(0)
    expect(second.stdout).toBe(first.stdout)
    expect(first.stdout).not.toMatch(/timestamp|serialNumber/)

    const bom: Bom = JSON.parse(first.stdout)
    // The workspace version, which the crates.io releases raise (amended on 9 Dec, decisions
    // "Maintainer: crates.io 0.1.1 with semver bounds, README window, yank of 0.1.0"), a
    // pre-release such as 0.2.0-dev between releases (amended on 11 Dec, decisions
    // "Maintainer: lugos-9tm.12 version window and lugos-9tm.18 Rust testing tripwire").
    const v = WORKSPACE_VERSION
    expect(v).toMatch(/^\d+\.\d+\.\d+(-dev)?$/)
    expect(checkAgainst(excerpt, bom)).toEqual([])
    expect(bom.metadata.component.purl).toBe(`pkg:cargo/lugos-governance@${v}`)
    expect(bom.metadata.properties).toEqual([{ name: 'lugos:closure', value: RUST_RESOLVE_NOTE }])
    const listed = new Map(bom.components.map((c) => [c.purl, licenceOf(c)]))
    expect(listed.get(`pkg:cargo/lugos-core@${v}`)).toBe('CECILL-C')
    expect(listed.get(`pkg:cargo/lugos-hitl@${v}`)).toBe('CECILL-C')
    expect(listed.get('pkg:cargo/aes-gcm@0.11.1')).toBe('Apache-2.0 OR MIT')
    expect(listed.get('pkg:cargo/unicode-ident@1.0.27')).toBe('(MIT OR Apache-2.0) AND Unicode-3.0')
    expect(listed.has(`pkg:cargo/lugos-testing@${v}`)).toBe(false)
    const root = bom.dependencies.find((d) => d.ref === bom.metadata.component.purl)
    expect(root?.dependsOn).toEqual([
      'pkg:cargo/aes-gcm@0.11.1',
      'pkg:cargo/futures@0.3.34',
      `pkg:cargo/lugos-core@${v}`,
      `pkg:cargo/lugos-hitl@${v}`,
      'pkg:cargo/serde@1.0.229',
      'pkg:cargo/serde_json@1.0.154',
    ])
  })

  it('lists the eleven workspace crates with their folders', () => {
    const members = cargoMembers(metadata)
    // With each Rust wave-4 crate whose directory exists (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved").
    // And each wave-5 crate whose directory exists (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
    expect(members).toHaveLength(
      11 + presentRustWave4(REPOSITORY).length + presentWave5(REPOSITORY, 'rust').length,
    )
    expect(members).toContainEqual({ name: 'lugos-provider-http', directory: 'rust/provider-http' })
  })
})

describe('Rust closures, planted', () => {
  it('follow normal dependencies only: a dev or build dependency, and what only it needs, stay out', () => {
    const id = (name: string) => `registry#${name}@1.0.0`
    const pkg = (name: string, license: string | null) => ({
      id: id(name),
      name,
      version: '1.0.0',
      license,
      manifest_path: `/w/rust/${name}/Cargo.toml`,
    })
    const dep = (name: string, ...kinds: (string | null)[]) => ({
      pkg: id(name),
      dep_kinds: kinds.map((kind) => ({ kind })),
    })
    const metadata: CargoMetadata = {
      packages: [
        pkg('a', 'CECILL-C'),
        pkg('b', 'MIT'),
        pkg('c', 'MIT'),
        pkg('d', null),
        pkg('e', 'ISC'),
      ],
      workspace_members: [id('a')],
      workspace_root: '/w/rust',
      resolve: {
        nodes: [
          { id: id('a'), deps: [dep('b', null, 'dev'), dep('c', 'dev'), dep('d', 'build')] },
          { id: id('b'), deps: [dep('e', null)] },
          { id: id('c'), deps: [] },
          { id: id('d'), deps: [] },
          { id: id('e'), deps: [] },
        ],
      },
    }
    const closure = rustClosure(metadata, 'a')
    expect(closure.root.dependsOn).toEqual(['pkg:cargo/b@1.0.0'])
    expect(closure.components.map((c) => `${c.purl} ${c.licence}`)).toEqual([
      'pkg:cargo/b@1.0.0 MIT',
      'pkg:cargo/e@1.0.0 ISC',
    ])
    expect(cargoMembers(metadata)).toEqual([{ name: 'a', directory: 'rust/a' }])
  })
})

describe('a wheel SBOM', () => {
  const names = [
    'lugos/x/__init__.py',
    'lugos_x-0.1.0.dist-info/METADATA',
    'lugos_x-0.1.0.dist-info/RECORD',
  ]
  const sbom = 'lugos_x-0.1.0.dist-info/sboms/sbom.cdx.json'
  const digest = `sha256=${'A'.repeat(42)}_`

  it('is refused when absent from the wheel or from RECORD, and accepted at its PEP 770 place with a digest and a size', () => {
    expect(wheelSbomProblems('x.whl', names, '')).toEqual([`x.whl: no ${sbom}`])
    expect(
      wheelSbomProblems('x.whl', [...names, sbom], 'lugos_x-0.1.0.dist-info/RECORD,,\n'),
    ).toEqual([`x.whl: RECORD lists no digest and size for ${sbom}`])
    expect(wheelSbomProblems('x.whl', [...names, sbom], `${sbom},${digest},12\n`)).toEqual([])
    expect(wheelSbomProblems('x.whl', ['a.py'], '')).toEqual(['x.whl: no .dist-info/RECORD'])
  })
})

describe('a crate SBOM', () => {
  it('is refused when the archive has no sbom.cdx.json at its root, and accepted when it has one', () => {
    const files = ['lugos-x-0.1.0/Cargo.toml', 'lugos-x-0.1.0/src/lib.rs']
    expect(crateSbomProblems('lugos-x-0.1.0.crate', files)).toEqual([
      'lugos-x-0.1.0.crate: holds no sbom.cdx.json',
    ])
    expect(
      crateSbomProblems('lugos-x-0.1.0.crate', [...files, 'lugos-x-0.1.0/src/sbom.cdx.json']),
    ).toEqual(['lugos-x-0.1.0.crate: holds no sbom.cdx.json'])
    expect(
      crateSbomProblems('lugos-x-0.1.0.crate', [...files, 'lugos-x-0.1.0/sbom.cdx.json']),
    ).toEqual([])
  })
})

describe('the closure licence check of a crate', () => {
  const closure = (licences: Record<string, string | undefined>): Closure => ({
    root: {
      name: 'lugos-x',
      version: '0.1.0',
      purl: 'pkg:cargo/lugos-x@0.1.0',
      licence: 'CECILL-C',
      dependsOn: [],
    },
    components: Object.entries(licences).map(([name, licence]) => ({
      name,
      version: '1.0.0',
      purl: `pkg:cargo/${name}@1.0.0`,
      licence,
      dependsOn: [],
    })),
  })

  it('allows Unicode-3.0 for unicode-ident alone, and refuses a licence outside the allow-list or none', () => {
    expect(
      checkCrateClosureLicences([
        closure({
          'unicode-ident': '(MIT OR Apache-2.0) AND Unicode-3.0',
          other: '(MIT OR Apache-2.0) AND Unicode-3.0',
          gpl: 'GPL-3.0-only',
          none: undefined,
          fine: 'MIT OR Apache-2.0',
        }),
      ]).map((violation) => violation.component),
    ).toEqual(['other', 'gpl', 'none'])
  })
})
