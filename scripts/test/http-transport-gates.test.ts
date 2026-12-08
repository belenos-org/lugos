// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The gates of ADR 0022, section 5: `ureq` stays on the deny-list except as an optional
// dependency of `lugos-provider-http` (its feature `ureq`); one test file of that crate may use
// `std::net`, for its loopback server; the crates of section 3 are approved at their versions.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findStdNet, NETWORK_TEST_FILES, parseRustGraph, scanRust } from '../lib/deps-rust.ts'
import {
  APPROVED_CRATES,
  type CargoPackage,
  checkRustLicences,
  optionalNetworkProblems,
} from '../lib/licences-rust.ts'

const GRAPH = parseRustGraph({
  packages: {
    '@lugos/core': { lugos: [], rust: ['futures'] },
    '@lugos/provider-http': { lugos: ['@lugos/core'], rust: ['futures', 'ureq', 'rustls'] },
    '@lugos/tools': { lugos: ['@lugos/core'], rust: ['ureq'] },
  },
})

const manifest = (name: string, dependencies: string) =>
  `[package]\nname = "lugos-${name}"\nversion = "0.1.0"\n\n[dependencies]\n${dependencies}\n`

describe('ureq, an optional dependency of provider-http only', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const plant = (crates: Record<string, string>) => {
    root = mkdtempSync(join(tmpdir(), 'lugos-http-gates-'))
    for (const [name, dependencies] of Object.entries(crates)) {
      mkdirSync(join(root, 'rust', name), { recursive: true })
      writeFileSync(join(root, 'rust', name, 'Cargo.toml'), manifest(name, dependencies))
    }
  }
  const reasons = async () =>
    (await scanRust(root, GRAPH)).map(({ path, reason }) => `${path}: ${reason}`)

  it('accepts ureq declared optional in provider-http, in a table or inline', async () => {
    plant({
      'provider-http': [
        'futures = "0.3"',
        'ureq = { version = "=3.6.0", optional = true, default-features = false }',
        '',
        '[dependencies.rustls]',
        'version = "=0.23.48"',
        'optional = true',
      ].join('\n'),
    })
    expect(await reasons()).toEqual([])
  })

  it('refuses ureq when it is not optional, and in any other crate', async () => {
    plant({
      'provider-http': 'ureq = { version = "=3.6.0" }',
      tools: 'ureq = { version = "=3.6.0", optional = true }',
    })
    expect(await reasons()).toEqual([
      'rust/provider-http/Cargo.toml: depends on "ureq", which is on the deny-list of async runtimes and network crates (ADR 0018, section 8)',
      'rust/tools/Cargo.toml: depends on "ureq", which is on the deny-list of async runtimes and network crates (ADR 0018, section 8)',
    ])
  })
})

describe('std::net in the loopback test file only', () => {
  it('lets the one listed test file use std::net and refuses it in every other file', () => {
    expect(NETWORK_TEST_FILES).toEqual(['rust/provider-http/tests/conformance_ureq_transport.rs'])
    const source = 'use std::net::TcpListener;\n'
    expect(findStdNet('rust/provider-http/tests/conformance_ureq_transport.rs', source)).toEqual([])
    expect(findStdNet('rust/provider-http/tests/other.rs', source)).toHaveLength(1)
    expect(findStdNet('rust/provider-http/src/transport/ureq.rs', source)).toHaveLength(1)
  })
})

describe('the licences of the ureq tree', () => {
  const cargo = (name: string, version: string): CargoPackage => ({
    name,
    version,
    license: 'MIT OR Apache-2.0',
    source: 'registry+https://github.com/rust-lang/crates.io-index',
  })
  const metadata = (dependents: { name: string; kind: string | null; optional: boolean }[]) => ({
    packages: [
      ...dependents.map(({ name, kind, optional }) => ({
        name,
        version: '0.1.0',
        source: null,
        dependencies: [{ name: 'ureq', kind, optional }],
      })),
      { name: 'ureq', version: '3.6.0', source: 'registry+x', dependencies: [] },
    ],
  })

  it('approves the crates of ADR 0022 at their versions', () => {
    expect(APPROVED_CRATES.ureq).toBe('3.6.0')
    expect(APPROVED_CRATES.rustls).toBe('0.23.48')
    expect(APPROVED_CRATES['rustls-native-certs']).toBe('0.8.5')
    expect(APPROVED_CRATES.ring).toBeNull()
  })

  it('allows ureq only when its one dependent is provider-http, as a normal optional dependency', () => {
    const allowed = optionalNetworkProblems(
      metadata([{ name: 'lugos-provider-http', kind: null, optional: true }]),
    )
    expect(allowed).toEqual({ problems: [], allowed: ['ureq'] })
    expect(checkRustLicences([cargo('ureq', '3.6.0')], allowed.allowed)).toEqual([])

    const wrong = optionalNetworkProblems(
      metadata([
        { name: 'lugos-provider-http', kind: null, optional: false },
        { name: 'lugos-tools', kind: null, optional: true },
        { name: 'lugos-core', kind: 'dev', optional: false },
      ]),
    )
    expect(wrong.allowed).toEqual([])
    expect(wrong.problems.map((problem) => `${problem.package}: ${problem.reason}`)).toEqual([
      'lugos-provider-http: depends on ureq without optional = true: ureq is allowed only behind the feature ureq of lugos-provider-http (ADR 0022, section 5)',
      'lugos-tools: depends on ureq: ureq is allowed only behind the feature ureq of lugos-provider-http (ADR 0022, section 5)',
      'lugos-core: depends on ureq: ureq is allowed only behind the feature ureq of lugos-provider-http (ADR 0022, section 5)',
    ])
    expect(checkRustLicences([cargo('ureq', '3.6.0')])).toHaveLength(1)
  })
})
