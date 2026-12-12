// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG19, workspace part (ADR 0018, sections 2, 7 and 11): the Rust workspace holds the four
// crates of wave 1, and those of wave 2 as they come (no other crate), with edition 2024, MSRV 1.85 and the CECILL-C licence, its toolchain file pins
// 1.85.1 with the three components, and the closure of its non-dev dependencies is exactly the
// registry crates ADR 0018 §11 lists. Read from the `cargo metadata` output that
// `scripts/ci-local.sh install` writes (offline, locked); T12a's planted tests cover the graph part.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { METADATA_PATH } from '../lib/licences-rust.ts'
import { presentRustWave4, presentWave3, presentWave5 } from '../lib/parity.ts'

const ROOT = join(import.meta.dirname, '..', '..')

/**
 * ADR 0018 §11: serde with derive, serde_json, futures, and their own dependencies; from wave 2,
 * `regex` and its own (`regex-automata`, `regex-syntax`, `aho-corasick`; maintainer, 5 Dec), and
 * `unicode-normalization` 0.1.25 and its own (`tinyvec`; maintainer, 5 Dec; M15 T21b).
 */
const SECTION_11 = [
  'aho-corasick',
  'futures',
  'futures-channel',
  'futures-core',
  'futures-executor',
  'futures-io',
  'futures-sink',
  'futures-task',
  'futures-util',
  'itoa',
  'memchr',
  'pin-project-lite',
  'proc-macro2',
  'quote',
  'regex',
  'regex-automata',
  'regex-syntax',
  'serde',
  'serde_core',
  'serde_derive',
  'serde_json',
  'slab',
  'syn',
  'tinyvec',
  'unicode-ident',
  'unicode-normalization',
  'zmij',
]
const CRATES = ['lugos-core', 'lugos-provider-http', 'lugos-testing', 'lugos-tools']
/** ADR 0018 §2: the crates wave 2 adds, each once its task starts (M15 T21a to T21d). */
const WAVE_2_CRATES = ['lugos-evals', 'lugos-hitl', 'lugos-otel', 'lugos-rag']
/**
 * ADR 0021 §2: the crates wave 3 adds, each once its directory exists (M18 T6 to T8b); and the
 * tree of `aes-gcm` 0.11.1 with `aes`, `alloc` and `getrandom` (ADR 0021 §6, the maintainer's Q2),
 * in the closure once `lugos-governance` names it (M18 T8b). Amended in M18 T1, ADR 0021 §2; decisions, 7 Dec, "Maintainer: M18 approved".
 */
const WAVE_3_CRATES = presentWave3(ROOT, 'rust').map((name) => `lugos-${name}`)
/** ADR 0027 §1: the crates Rust's wave 4 adds, each once its directory exists (M22 T4 and T5) (amended in M22 T1, ADR 0027 §7; decisions, 11 Dec, "Maintainer: M22 approved"). */
const WAVE_4_CRATES = presentRustWave4(ROOT).map((name) => `lugos-${name}`)
/**
 * ADR 0029 §1: the crates wave 5 adds, each once its directory exists (M23 T4 and T6), and the tree of
 * `axum` 0.8.9 without its default features (ADR 0029 §3), in the closure once `lugos-axum` exists
 * (amended in M23 T1, ADR 0029 §9; decisions, 12 Dec, "Maintainer: M23 approved").
 */
const WAVE_5_CRATES = presentWave5(ROOT, 'rust').map((name) => `lugos-${name}`)
const AXUM_TREE = [
  'axum',
  'axum-core',
  'bytes',
  'http',
  'http-body',
  'http-body-util',
  'matchit',
  'mime',
  'percent-encoding',
  'sync_wrapper',
  'tower',
  'tower-layer',
  'tower-service',
]
const AES_GCM_TREE = [
  'aead',
  'aes',
  'aes-gcm',
  'block-buffer',
  'cfg-if',
  'cipher',
  'cmov',
  'cpubits',
  'cpufeatures',
  'crypto-common',
  'ctr',
  'ctutils',
  'getrandom',
  'ghash',
  'hybrid-array',
  'inout',
  'libc',
  'polyval',
  'r-efi',
  'rand_core',
  'typenum',
  'universal-hash',
]
const GOVERNANCE_MANIFEST = join(ROOT, 'rust', 'governance', 'Cargo.toml')
const CLOSURE = [
  ...SECTION_11,
  ...(existsSync(GOVERNANCE_MANIFEST) &&
  /^aes-gcm\b/m.test(readFileSync(GOVERNANCE_MANIFEST, 'utf8'))
    ? AES_GCM_TREE
    : []),
  ...(WAVE_5_CRATES.includes('lugos-axum') ? AXUM_TREE : []),
].sort()

type Package = {
  id: string
  name: string
  edition: string
  rust_version: string | null
  license: string | null
  source: string | null
}
type Node = { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }
type Metadata = { packages: Package[]; workspace_members: string[]; resolve: { nodes: Node[] } }

/** What breaks FR-LANG19 in a `cargo metadata` output and a rust-toolchain.toml text. */
function workspaceViolations(metadata: Metadata, toolchain: string): string[] {
  const violations: string[] = []
  const byId = new Map(metadata.packages.map((item) => [item.id, item]))
  const members = metadata.workspace_members.flatMap((id) => byId.get(id) ?? [])
  const names = members.map((item) => item.name).sort()
  const known = (name: string) =>
    CRATES.includes(name) ||
    WAVE_2_CRATES.includes(name) ||
    WAVE_3_CRATES.includes(name) ||
    WAVE_4_CRATES.includes(name) ||
    WAVE_5_CRATES.includes(name)
  if (!CRATES.every((name) => names.includes(name)) || !names.every(known)) {
    violations.push(`members are ${names.join(', ')}`)
  }
  for (const member of members) {
    if (member.edition !== '2024') violations.push(`${member.name}: edition ${member.edition}`)
    if (member.rust_version !== '1.85') {
      violations.push(`${member.name}: rust-version ${member.rust_version}`)
    }
    if (member.license !== 'CECILL-C') violations.push(`${member.name}: license ${member.license}`)
  }
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))
  const reached = new Set<string>()
  const pending = [...metadata.workspace_members]
  while (pending.length > 0) {
    for (const dep of nodes.get(pending.pop() ?? '')?.deps ?? []) {
      const normal = dep.dep_kinds.some(({ kind }) => kind === null || kind === 'build')
      if (normal && !reached.has(dep.pkg)) {
        reached.add(dep.pkg)
        pending.push(dep.pkg)
      }
    }
  }
  const closure = [...reached]
    .flatMap((id) => {
      const item = byId.get(id)
      return item?.source ? [item.name] : []
    })
    .sort()
  if (closure.join() !== CLOSURE.join()) {
    violations.push(`the non-dev closure is ${closure.join(', ')}`)
  }
  const channel = /^\s*channel\s*=\s*"([^"]+)"/m.exec(toolchain)?.[1]
  if (channel !== '1.85.1') violations.push(`rust-toolchain.toml pins ${channel}`)
  for (const component of ['rustfmt', 'clippy', 'llvm-tools']) {
    if (!new RegExp(`^\\s*components\\s*=.*"${component}"`, 'm').test(toolchain)) {
      violations.push(`rust-toolchain.toml lacks ${component}`)
    }
  }
  return violations
}

describe('the Rust workspace', () => {
  const metadata = JSON.parse(readFileSync(join(ROOT, METADATA_PATH), 'utf8')) as Metadata
  const toolchain = readFileSync(join(ROOT, 'rust', 'rust-toolchain.toml'), 'utf8')

  it('FR-LANG19: given rust/ after install, when cargo metadata --offline --locked has run, then the workspace holds the four crates with edition 2024, rust-version = "1.85", license = "CECILL-C", and the non-dev dependency closure is exactly the crates ADR 0018 §11 lists', () => {
    expect(workspaceViolations(metadata, toolchain)).toEqual([])
  })

  it('given a member that is neither a wave-1 nor a wave-2 crate, when the workspace is checked, then it is named (M15 T21c1)', () => {
    const extra: Package = {
      id: 'lugos-extra-id',
      name: 'lugos-extra',
      edition: '2024',
      rust_version: '1.85',
      license: 'CECILL-C',
      source: null,
    }
    const planted: Metadata = {
      ...metadata,
      packages: [...metadata.packages, extra],
      workspace_members: [...metadata.workspace_members, extra.id],
    }
    const violations = workspaceViolations(planted, toolchain)
    expect(violations.some((line) => /^members are .*\blugos-extra\b/.test(line))).toBe(true)
  })

  it('names each departure: an edition, a missing crate, a crate outside §11, the toolchain pin', () => {
    const core = metadata.packages.find((item) => item.name === 'lugos-core')
    const tokio: Package = {
      id: 'tokio-id',
      name: 'tokio',
      edition: '2021',
      rust_version: null,
      license: 'MIT',
      source: 'registry+https://github.com/rust-lang/crates.io-index',
    }
    const planted: Metadata = {
      packages: [
        ...metadata.packages.map((item) =>
          item.name === 'lugos-tools' ? { ...item, edition: '2021' } : item,
        ),
        tokio,
      ],
      workspace_members: metadata.workspace_members.filter((id) => !id.includes('provider-http')),
      resolve: {
        nodes: metadata.resolve.nodes.map((node) =>
          node.id === core?.id
            ? { ...node, deps: [...node.deps, { pkg: 'tokio-id', dep_kinds: [{ kind: null }] }] }
            : node,
        ),
      },
    }
    const violations = workspaceViolations(planted, toolchain.replace('1.85.1', '1.86.0'))
    const kept = metadata.workspace_members
      .filter((id) => !id.includes('provider-http'))
      .flatMap((id) => metadata.packages.find((item) => item.id === id)?.name ?? [])
      .sort()
    expect(kept).not.toContain('lugos-provider-http')
    expect(violations).toContain(`members are ${kept.join(', ')}`)
    expect(violations).toContain('lugos-tools: edition 2021')
    expect(violations.some((line) => /non-dev closure is .*\btokio\b/.test(line))).toBe(true)
    expect(violations).toContain('rust-toolchain.toml pins 1.86.0')
  })
})
