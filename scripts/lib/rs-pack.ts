// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG29 (ADR 0018, section 8): the `.crate` archives that `cargo package --workspace` writes,
// read back: each holds the licence copies and its README, and its normalized `Cargo.toml` keeps
// the fields of FR-LANG19. Nothing here publishes.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** The files every archive holds at its top folder. */
const REQUIRED = ['LICENSE', 'LICENSE.fr', 'README.md']

/** The fields of FR-LANG19 a packaged manifest keeps, with their values. */
const FIELDS: readonly (readonly [string, string])[] = [
  ['edition', '2024'],
  ['rust-version', '1.85'],
  ['license', 'CECILL-C'],
]

/** The problems of one archive, from its file list (`<crate>-<version>/…`) and its Cargo.toml. */
export function crateProblems(archive: string, files: string[], manifest: string): string[] {
  const top = new Set(files.map((file) => file.split('/').slice(1).join('/')))
  const problems = REQUIRED.filter((name) => !top.has(name)).map(
    (name) => `${archive}: holds no ${name}`,
  )
  const section = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(manifest)?.[1] ?? ''
  for (const [field, expected] of FIELDS) {
    const value = new RegExp(`^${field}\\s*=\\s*"([^"]*)"`, 'm').exec(section)?.[1]
    if (value !== expected)
      problems.push(
        `${archive}: Cargo.toml has ${field} ${value === undefined ? 'no value' : `"${value}"`}, not "${expected}"`,
      )
  }
  return problems
}

/** The problem of an archive without its SBOM at its root (ADR 0018, amendment of 2026-12-08). */
export function crateSbomProblems(archive: string, files: readonly string[]): string[] {
  const top = files.map((file) => file.split('/').slice(1).join('/'))
  return top.includes('sbom.cdx.json') ? [] : [`${archive}: holds no sbom.cdx.json`]
}

/** The usage test targets of an archive (`tests/usage_*.rs`), sorted. */
export function usageTestsOf(files: string[]): string[] {
  return files
    .map((file) => /^[^/]+\/tests\/(usage_[^/]+)\.rs$/.exec(file)?.[1])
    .filter((name): name is string => name !== undefined)
    .sort()
}

/**
 * Unpacks an archive into `directory`, emptied first; returns the problem, if any. `cargo package`
 * dates every file 2006-07-24, so restoring those times at the same path and version would let
 * cargo's fingerprints in the shared target folder keep a build of earlier contents: `-m` dates
 * the files now, newer than any earlier build, and cargo rebuilds the crate.
 */
export function unpackCrate(archive: string, directory: string): string | undefined {
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const unpack = spawnSync('tar', ['xzmf', archive, '-C', directory, '--strip-components=1'], {
    encoding: 'utf8',
  })
  return unpack.status === 0 ? undefined : `could not be unpacked: ${unpack.stderr}`
}

/** A lugos crate's folder or file, as cargo names it in a source or target folder. */
const LUGOS = /^(?:lib)?lugos[-_]/

/** The entries of `directory` (none when it does not exist). */
function entries(directory: string): string[] {
  return existsSync(directory) ? readdirSync(directory) : []
}

/**
 * Removes what lets `cargo package --workspace` verify a crate against earlier contents of
 * another lugos crate of the same version: the copies of the archives unpacked into
 * `<cargoHome>/registry/src/-<hash>/` (the temporary local registries, whose names start with
 * `-`; crates.io sources are kept), which cargo never unpacks again, and, in the verify
 * `target` folder, the builds of the lugos crates (`.fingerprint`, `deps`, `build` and
 * `incremental` of each profile), which cargo fingerprints by name and version only, as a
 * registry source cannot change. The other crates' builds stay cached.
 */
export function clearStaleLugos(cargoHome: string, target: string): void {
  const sources = join(cargoHome, 'registry', 'src')
  for (const registry of entries(sources).filter((name) => name.startsWith('-')))
    for (const crate of entries(join(sources, registry)).filter((name) => LUGOS.test(name)))
      rmSync(join(sources, registry, crate), { recursive: true, force: true })
  for (const profile of entries(target))
    for (const kind of ['.fingerprint', 'deps', 'build', 'incremental']) {
      const folder = join(target, profile, kind)
      for (const name of entries(folder).filter((entry) => LUGOS.test(entry)))
        rmSync(join(folder, name), { recursive: true, force: true })
    }
}
