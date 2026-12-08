// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG34 (ADR 0018, sections 8 and 11): the licence allow-list of ADR 0001, section 6, over the
// Rust tree, read from the `cargo metadata` output that `scripts/ci-local.sh install` writes to
// .cache/rust/metadata.json (the images have the toolchain; the `check` stage does not). Three rules:
// the licence field with the exception table of `licences.ts`, the name deny-list of async runtimes
// and network crates, and the closed list of registry crates the maintainer approved (D2).
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type ClosureLicenceViolation, exceptionsFor, isLicenceAllowed } from './licences.ts'
import type { Closure } from './sbom.ts'

export type CargoPackage = {
  name: string
  version: string
  license: string | null
  source: string | null
}
export type RustLicenceViolation = { package: string; version: string; reason: string }

/** Refused whatever their licence: a runtime would choose for the caller, and lugos opens no socket. */
export const DENIED_CRATES: readonly string[] = [
  'tokio',
  'async-std',
  'smol',
  'mio',
  'hyper',
  'reqwest',
  'ureq',
  'socket2',
]

/**
 * The registry crates ADR 0018, section 11 names, approved by the maintainer on 2026-12-04 (D2),
 * and `regex` and `unicode-normalization` on 2026-12-05 (wave 2, `evals` and `rag`): the direct
 * dependencies at their exact versions, and their own dependencies at any version.
 * `unicode-normalization` is pinned at 0.1.25, because 0.1.26 adds `Unicode-3.0` to its licence
 * (decisions, 5 Dec). `aes-gcm` 0.11.1 and its tree, for `lugos-governance` only, on 2026-12-07 (ADR 0021
 * §6, Q2: decisions, 7 Dec, "Maintainer: M18 approved"); `r-efi`, on UEFI targets only, is
 * `MIT OR Apache-2.0 OR LGPL-2.1-or-later`. Any other registry crate stops the work for the
 * maintainer.
 */
export const APPROVED_CRATES: Readonly<Record<string, string | null>> = {
  serde: '1.0.229',
  serde_json: '1.0.154',
  futures: '0.3.34',
  serde_core: null,
  serde_derive: null,
  'proc-macro2': null,
  quote: null,
  syn: null,
  'unicode-ident': null,
  itoa: null,
  zmij: null,
  memchr: null,
  'futures-core': null,
  'futures-util': null,
  'futures-channel': null,
  'futures-task': null,
  'futures-sink': null,
  'futures-io': null,
  'futures-executor': null,
  'pin-project-lite': null,
  slab: null,
  regex: '1.13.2',
  'regex-automata': null,
  'regex-syntax': null,
  'aho-corasick': null,
  'unicode-normalization': '0.1.25',
  tinyvec: null,
  'aes-gcm': '0.11.1',
  aead: null,
  aes: null,
  'block-buffer': null,
  'cfg-if': null,
  cipher: null,
  cmov: null,
  cpubits: null,
  cpufeatures: null,
  'crypto-common': null,
  ctr: null,
  ctutils: null,
  getrandom: null,
  ghash: null,
  'hybrid-array': null,
  inout: null,
  libc: null,
  polyval: null,
  'r-efi': null,
  rand_core: null,
  typenum: null,
  'universal-hash': null,
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The packages of a `cargo metadata --format-version 1` output. */
export function cargoPackages(metadata: unknown): CargoPackage[] {
  const packages = isRecord(metadata) ? metadata.packages : undefined
  if (!Array.isArray(packages)) throw new Error('not a cargo metadata output: no "packages" list')
  return packages.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.version !== 'string') {
      throw new Error('not a cargo metadata output: a package has no name or version')
    }
    return {
      name: entry.name,
      version: entry.version,
      license: typeof entry.license === 'string' ? entry.license : null,
      source: typeof entry.source === 'string' ? entry.source : null,
    }
  })
}

/** Every rule each package breaks; workspace and path packages (no source) are checked for licence only. */
export function checkRustLicences(packages: readonly CargoPackage[]): RustLicenceViolation[] {
  const violations: RustLicenceViolation[] = []
  for (const { name, version, license, source } of packages) {
    const fail = (reason: string) => violations.push({ package: name, version, reason })
    if (DENIED_CRATES.includes(name)) {
      fail(
        'is on the deny-list of async runtimes and network crates: lugos chooses no runtime and opens no socket (ADR 0018, sections 7 and 8)',
      )
      continue
    }
    if (license === null) {
      fail('has no SPDX licence field (a license-file alone is not enough)')
    } else if (!isLicenceAllowed(license, exceptionsFor('cargo', name))) {
      fail(`licence ${JSON.stringify(license)} is not in the allow-list`)
    }
    if (source === null) continue
    const approved = APPROVED_CRATES[name]
    if (approved === undefined) {
      fail(
        'is not among the crates ADR 0018 §11 approves: a new crate needs the maintainer (AGENTS.md)',
      )
    } else if (approved !== null && approved !== version) {
      fail(
        `is approved at version ${approved} only (ADR 0018, section 11): a change needs the maintainer`,
      )
    }
  }
  return violations
}

/** Where `scripts/ci-local.sh install` and `rs-check` write the `cargo metadata` output. */
export const METADATA_PATH = '.cache/rust/metadata.json'

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

/**
 * The packages of the Rust tree: none when `rust/Cargo.toml` does not exist (no workspace yet),
 * else those of the metadata file, which must exist.
 */
export async function readCargoMetadata(
  root: string,
): Promise<{ packages: CargoPackage[]; problem: string | null }> {
  if (!(await exists(join(root, 'rust', 'Cargo.toml')))) return { packages: [], problem: null }
  const text = await readFile(join(root, METADATA_PATH), 'utf8').catch(() => null)
  if (text === null) {
    return {
      packages: [],
      problem: `${METADATA_PATH} is missing: run scripts/ci-local.sh install`,
    }
  }
  return { packages: cargoPackages(JSON.parse(text)), problem: null }
}

/** The closure check of ADR 0013, section 6 for one crate's SBOM: the exception table applies. */
export const checkCrateClosureLicences = (
  closures: readonly Closure[],
): ClosureLicenceViolation[] =>
  closures.flatMap((closure) =>
    closure.components
      .filter(
        (component) => !isLicenceAllowed(component.licence, exceptionsFor('cargo', component.name)),
      )
      .map(({ name, version, licence }) => ({
        package: closure.root.name,
        component: name,
        version,
        licence,
      })),
  )
