// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-PRT19 (M18; ADR 0021, sections 2 and 6): `aes_gcm` is named only by the cipher module of
// lugos-governance, `rust/governance/src/runtime/cipher.rs`, and by that crate's tests; check-deps
// refuses it anywhere else in rust/.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CIPHER_MODULE, findCipherUse, parseRustGraph, scanRust } from '../lib/deps-rust.ts'

const ROOT = join(import.meta.dirname, '..', '..')

const GRAPH = parseRustGraph({
  packages: {
    '@lugos/core': { lugos: [], external: [], rust: ['serde'] },
    '@lugos/governance': { lugos: ['@lugos/core'], external: [], rust: ['aes-gcm'] },
  },
})

describe('the aes_gcm import rule', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }

  const plant = () => {
    root = mkdtempSync(join(tmpdir(), 'lugos-cipher-rs-'))
    put('rust/Cargo.toml', '[workspace]\nmembers = ["core", "governance"]\n')
    put('rust/core/Cargo.toml', '[package]\nname = "lugos-core"\n\n[dependencies]\nserde = "1"\n')
    put('rust/core/src/lib.rs', '//! Core: no aes_gcm here.\n')
    put(
      'rust/governance/Cargo.toml',
      '[package]\nname = "lugos-governance"\n\n[dependencies]\naes-gcm = { workspace = true }\n',
    )
    put(
      'rust/governance/src/lib.rs',
      '//! Governance, sealed by aes_gcm in its cipher.\nmod runtime;\n',
    )
    put(CIPHER_MODULE, 'use aes_gcm::{Aes256Gcm, KeyInit};\n')
    put('rust/governance/tests/unit_cipher.rs', 'use aes_gcm::Aes256Gcm;\n')
  }

  it('FR-PRT19: given aes_gcm named by the cipher module, governance tests and comments only, when check-deps runs, then it passes', async () => {
    plant()
    expect(await scanRust(root, GRAPH)).toEqual([])
  })

  it('FR-PRT19: given a planted use aes_gcm outside rust/governance/src/runtime/cipher.rs, when check-deps runs, then each fails naming the file and the line', async () => {
    plant()
    put('rust/governance/src/runtime/encrypted.rs', '//! Sealing.\n\nuse aes_gcm::Aes256Gcm;\n')
    put('rust/core/src/domain/keys.rs', 'pub type Key = aes_gcm::Key<aes_gcm::Aes256Gcm>;\n')
    const found = (await scanRust(root, GRAPH)).filter(({ reason }) => reason.includes('aes_gcm'))
    expect(found.map(({ path, reason }) => `${path} ${reason.split(':')[0]}`)).toEqual([
      'rust/core/src/domain/keys.rs line 1',
      'rust/governance/src/runtime/encrypted.rs line 3',
    ])
  })

  it('FR-PRT19: given the repository, when the import rule reads every Rust file, then only the cipher module names aes_gcm among the sources', async () => {
    const graph = parseRustGraph(
      JSON.parse(readFileSync(join(ROOT, 'dependency-graph.json'), 'utf8')),
    )
    expect(graph['@lugos/governance']?.rust).toContain('aes-gcm')
    expect(await scanRust(ROOT, graph)).toEqual([])
    const cipher = readFileSync(join(ROOT, CIPHER_MODULE), 'utf8')
    expect(findCipherUse('rust/governance/src/runtime/keys.rs', cipher)).not.toEqual([])
    expect(findCipherUse(CIPHER_MODULE, cipher)).toEqual([])
  })
})
