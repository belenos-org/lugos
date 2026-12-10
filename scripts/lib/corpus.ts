// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The data corpus (ADR 0023, Q5): for each published release, the run records and the sealed
// store that release wrote, kept under `conformance/corpus/<release>/` and read by the current
// code of every language in the `interop` stage (`scripts/interop-corpus.ts`).
// `scripts/corpus-write.ts` writes a release's folder once, from the registry; this module only
// names the releases and reads what their folders hold, so it imports no package.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Where the corpus lives, relative to the repository root. */
export const CORPUS = 'conformance/corpus'

/** A published release whose data the corpus keeps. */
export type Release = {
  /** The folder under `conformance/corpus/`. */
  readonly id: string
  readonly language: 'typescript' | 'python' | 'rust'
  /** The language as the documents name it. */
  readonly name: 'TypeScript' | 'Python' | 'Rust'
  readonly version: string
  readonly registry: 'npm' | 'PyPI' | 'crates.io'
  /** The packages installed from the registry, at `version`. */
  readonly packages: readonly string[]
  /** Whether the release has the package that seals a store (governance). */
  readonly sealed: boolean
  /**
   * The conformance pin the release was built and tested at, which docs/compatibility.md shows for
   * it whatever the current pin (`null` for the reference). Python 0.1.0 and Rust 0.1.1 predate
   * the declared pin, so their artifacts declare none: the pin is the one ADR 0023 records,
   * `conformance/pin.json` when they were built.
   */
  readonly pin: string | null
}

/**
 * The releases the corpus keeps, one per published version of each language. npm 0.9.0 has no
 * `@lugos/governance`, so it writes run records only.
 */
export const RELEASES: readonly Release[] = [
  {
    id: 'typescript-0.9.0',
    language: 'typescript',
    name: 'TypeScript',
    version: '0.9.0',
    registry: 'npm',
    packages: ['@lugos/core', '@lugos/hitl', '@lugos/testing'],
    sealed: false,
    pin: null,
  },
  {
    id: 'python-0.1.0',
    language: 'python',
    name: 'Python',
    version: '0.1.0',
    registry: 'PyPI',
    packages: ['lugos-core', 'lugos-testing', 'lugos-hitl', 'lugos-governance'],
    sealed: true,
    pin: '91128970',
  },
  {
    id: 'rust-0.1.1',
    language: 'rust',
    name: 'Rust',
    version: '0.1.1',
    registry: 'crates.io',
    packages: ['lugos-testing', 'lugos-governance'],
    sealed: true,
    pin: 'a912c290',
  },
]

/** What `scripts/corpus-write.ts` records of a release beside its data, in `release.json`. */
export type ReleaseFile = {
  readonly about: string
  readonly language: Release['language']
  readonly version: string
  readonly registry: Release['registry']
  /** Every lugos package the writer ran on, with the version the registry gave. */
  readonly installed: { readonly [name: string]: string }
  /** The programs that drove the release's packages, and where they came from. */
  readonly writers: readonly string[]
}

/** One release's folder as it is on disk: its run cases, and whether it holds a sealed store. */
export type CorpusEntry = {
  readonly id: string
  readonly folder: string
  readonly cases: readonly string[]
  readonly sealed: boolean
}

/** The folders under `conformance/corpus/` of the tree at `root`, sorted, with what each holds. */
export function corpusEntries(root: string): CorpusEntry[] {
  const base = join(root, CORPUS)
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((id) => {
      const folder = `${CORPUS}/${id}`
      const runs = join(root, folder, 'runs')
      const cases = existsSync(runs)
        ? readdirSync(runs, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort()
        : []
      return { id, folder, cases, sealed: existsSync(join(root, folder, 'sealed/store.json')) }
    })
}

/** The release file of an entry, if it has one. */
export function releaseFileOf(root: string, entry: CorpusEntry): ReleaseFile | undefined {
  const path = join(root, entry.folder, 'release.json')
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}
