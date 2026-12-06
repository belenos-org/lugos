// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG29: what `rs-pack` checks in each `.crate` archive that `cargo package --workspace`
// writes: the licence copies and the README, and the manifest fields of FR-LANG19. The archives
// themselves are built and their usage tests run in the Rust image (`scripts/ci-local.sh rs-pack`).
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clearStaleLugos, crateProblems, unpackCrate, usageTestsOf } from '../lib/rs-pack.ts'

const MANIFEST = [
  '[package]',
  'edition = "2024"',
  'rust-version = "1.85"',
  'name = "lugos-core"',
  'version = "0.1.0"',
  'readme = "README.md"',
  'license = "CECILL-C"',
  '',
].join('\n')

const FILES = [
  'lugos-core-0.1.0/Cargo.toml',
  'lugos-core-0.1.0/LICENSE',
  'lugos-core-0.1.0/LICENSE.fr',
  'lugos-core-0.1.0/README.md',
  'lugos-core-0.1.0/src/lib.rs',
  'lugos-core-0.1.0/tests/usage_run.rs',
  'lugos-core-0.1.0/tests/unit_run.rs',
]

describe('crateProblems', () => {
  it('FR-LANG29: given an archive with LICENSE, LICENSE.fr, README.md and the manifest fields of FR-LANG19, when rs-pack inspects it, then it has no problem', () => {
    expect(crateProblems('lugos-core-0.1.0.crate', FILES, MANIFEST)).toEqual([])
  })

  it('FR-LANG29: given an archive without LICENSE.fr or README.md, or with another edition, rust-version or licence, when rs-pack inspects it, then each problem names the archive and what is wrong', () => {
    const files = FILES.filter((file) => !/LICENSE\.fr|README/.test(file))
    const manifest = MANIFEST.replace('"2024"', '"2021"')
      .replace('"1.85"', '"1.80"')
      .replace('"CECILL-C"', '"MIT"')
    expect(crateProblems('lugos-core-0.1.0.crate', files, manifest)).toEqual([
      'lugos-core-0.1.0.crate: holds no LICENSE.fr',
      'lugos-core-0.1.0.crate: holds no README.md',
      'lugos-core-0.1.0.crate: Cargo.toml has edition "2021", not "2024"',
      'lugos-core-0.1.0.crate: Cargo.toml has rust-version "1.80", not "1.85"',
      'lugos-core-0.1.0.crate: Cargo.toml has license "MIT", not "CECILL-C"',
    ])
  })
})

describe('usageTestsOf', () => {
  it('given the files of an archive, when its usage tests are listed, then they are the tests/usage_*.rs targets, sorted', () => {
    expect(usageTestsOf([...FILES, 'lugos-core-0.1.0/tests/usage_a.rs'])).toEqual([
      'usage_a',
      'usage_run',
    ])
  })
})

/** The fixed time `cargo package` gives every file of an archive (2006-07-24), in seconds. */
const CARGO_MTIME = 1153704088

/** Writes `<folder>/demo-0.1.0.crate` holding `files`, every entry dated as cargo dates them. */
function plantCrate(folder: string, files: Record<string, string>): string {
  const source = join(folder, 'source')
  rmSync(source, { recursive: true, force: true })
  for (const [name, text] of Object.entries(files)) {
    const path = join(source, 'demo-0.1.0', name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
    utimesSync(path, CARGO_MTIME, CARGO_MTIME)
  }
  const archive = join(folder, 'demo-0.1.0.crate')
  spawnSync('tar', ['czf', archive, '-C', source, 'demo-0.1.0'])
  return archive
}

describe('unpackCrate', () => {
  it('FR-LANG29: given a crate unpacked and built, then changed at the same version, when rs-pack unpacks it again, then the folder holds only the new contents, each file newer than the earlier build, so cargo rebuilds it', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rs-pack-'))
    const directory = join(folder, 'unpacked')
    expect(
      unpackCrate(plantCrate(folder, { 'src/lib.rs': 'old', 'src/gone.rs': 'x' }), directory),
    ).toBeUndefined()
    // The earlier build: cargo's fingerprint of the crate, written after its sources.
    const build = join(folder, 'build-stamp')
    writeFileSync(build, '')
    const built = Date.now() / 1000 - 2
    utimesSync(build, built, built)

    expect(unpackCrate(plantCrate(folder, { 'src/lib.rs': 'new' }), directory)).toBeUndefined()

    expect(readFileSync(join(directory, 'src/lib.rs'), 'utf8')).toBe('new')
    expect(existsSync(join(directory, 'src/gone.rs'))).toBe(false)
    expect(statSync(join(directory, 'src/lib.rs')).mtimeMs).toBeGreaterThan(statSync(build).mtimeMs)
    rmSync(folder, { recursive: true, force: true })
  })
})

/** Creates each path under `root`, as a folder when it ends with `/`, else as an empty file. */
function plant(root: string, paths: string[]): void {
  for (const path of paths) {
    const full = join(root, path)
    mkdirSync(path.endsWith('/') ? full : join(full, '..'), { recursive: true })
    if (!path.endsWith('/')) writeFileSync(full, '')
  }
}

/** Every file and folder under `root`, relative, sorted. */
function tree(root: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).sort()
}

describe('clearStaleLugos', () => {
  it('FR-LANG29: given the unpacked lugos crates of a temporary registry and their builds in the verify target folder, beside crates.io sources and builds, when rs-pack clears them before packing, then exactly the lugos ones are gone, so the verify builds the current contents of every lugos crate', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rs-pack-'))
    const cargoHome = join(folder, 'cargo')
    const target = join(folder, 'verify')
    plant(cargoHome, [
      'registry/src/-8616779cb9968e6a/lugos-core-0.1.0/src/lib.rs',
      'registry/src/-8616779cb9968e6a/lugos-testing-0.1.0/src/lib.rs',
      'registry/src/index.crates.io-1949cf8c6b5b557f/serde-1.0.229/src/lib.rs',
      'registry/src/index.crates.io-1949cf8c6b5b557f/lugos-core-0.1.0/src/lib.rs',
    ])
    plant(target, [
      'debug/.fingerprint/lugos-core-0123456789abcdef/lib-lugos_core',
      'debug/.fingerprint/serde-0123456789abcdef/lib-serde',
      'debug/deps/liblugos_core-0123456789abcdef.rlib',
      'debug/deps/liblugos_core-0123456789abcdef.rmeta',
      'debug/deps/lugos_core-0123456789abcdef.d',
      'debug/deps/libserde-0123456789abcdef.rlib',
      'debug/build/lugos-core-0123456789abcdef/output',
      'debug/build/serde-0123456789abcdef/output',
      'debug/incremental/lugos_core-0123456789abcdef/s-1/',
      'package/lugos-core-0.1.0.crate',
    ])

    clearStaleLugos(cargoHome, target)

    expect(tree(join(cargoHome, 'registry/src'))).toEqual([
      '-8616779cb9968e6a',
      'index.crates.io-1949cf8c6b5b557f',
      'index.crates.io-1949cf8c6b5b557f/lugos-core-0.1.0',
      'index.crates.io-1949cf8c6b5b557f/lugos-core-0.1.0/src',
      'index.crates.io-1949cf8c6b5b557f/lugos-core-0.1.0/src/lib.rs',
      'index.crates.io-1949cf8c6b5b557f/serde-1.0.229',
      'index.crates.io-1949cf8c6b5b557f/serde-1.0.229/src',
      'index.crates.io-1949cf8c6b5b557f/serde-1.0.229/src/lib.rs',
    ])
    expect(tree(target)).toEqual([
      'debug',
      'debug/.fingerprint',
      'debug/.fingerprint/serde-0123456789abcdef',
      'debug/.fingerprint/serde-0123456789abcdef/lib-serde',
      'debug/build',
      'debug/build/serde-0123456789abcdef',
      'debug/build/serde-0123456789abcdef/output',
      'debug/deps',
      'debug/deps/libserde-0123456789abcdef.rlib',
      'debug/incremental',
      'package',
      'package/lugos-core-0.1.0.crate',
    ])
    rmSync(folder, { recursive: true, force: true })
  })

  it('given a CARGO_HOME and a target folder that do not exist yet, when rs-pack clears them, then nothing fails', () => {
    const folder = mkdtempSync(join(tmpdir(), 'rs-pack-'))
    expect(() => clearStaleLugos(join(folder, 'cargo'), join(folder, 'verify'))).not.toThrow()
    rmSync(folder, { recursive: true, force: true })
  })
})
