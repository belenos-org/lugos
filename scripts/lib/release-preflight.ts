// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The release-mode preflight (lugos-9tm.12, finding packaging-ts-01): before a language's
// packages are published, its version must be a release number that no recorded release, git tag
// or registry already holds, and TypeScript must have no changeset left pending. The registries
// are read by scripts/release-preflight.ts at release time only; this module is pure, so its tests
// use fixtures and never the network.
export type ReleaseLanguage = 'typescript' | 'python' | 'rust'
export type PreflightInput = {
  readonly language: ReleaseLanguage
  /** The version the tree gives the language's packages. */
  readonly version: string
  /** The versions `RELEASES` records for the language. */
  readonly released: readonly string[]
  /** The repository's git tags. */
  readonly tags: readonly string[]
  /** The changeset files of `.changeset/` other than its README. */
  readonly pendingChangesets: readonly string[]
  /** Each package of the release, with the versions its registry lists. */
  readonly published: Readonly<Record<string, readonly string[]>>
}

export const REGISTRY: Readonly<Record<ReleaseLanguage, string>> = {
  typescript: 'npm',
  python: 'PyPI',
  rust: 'crates.io',
}

/** The tag a release of the language gets: `v<version>` for the reference, as `v0.9.0`. */
export const releaseTag = (language: ReleaseLanguage, version: string): string =>
  language === 'typescript' ? `v${version}` : `${language}-v${version}`

/** A pre-release number: SemVer's `-…` suffix, or PEP 440's `aN`, `bN`, `rcN` or `.devN`. */
const PRE_RELEASE: Readonly<Record<ReleaseLanguage, RegExp>> = {
  typescript: /-/,
  python: /(?:a|b|rc|\.dev)\d*$/,
  rust: /-/,
}

/** Why the language's version must not be published now; empty when it may. */
export function preflightProblems(input: PreflightInput): string[] {
  const { language, version } = input
  const problems: string[] = []
  if (PRE_RELEASE[language].test(version)) {
    problems.push(`${language} ${version} is a pre-release: set the release version first`)
  }
  if (input.released.includes(version)) {
    problems.push(`${language} ${version} is already released (RELEASES in scripts/lib/corpus.ts)`)
  }
  const tag = releaseTag(language, version)
  if (input.tags.includes(tag)) problems.push(`the tag ${tag} already exists`)
  if (language === 'typescript' && input.pendingChangesets.length > 0) {
    problems.push(
      `${input.pendingChangesets.length} changesets are pending (${input.pendingChangesets.join(', ')}): run changeset version first`,
    )
  }
  for (const [name, versions] of Object.entries(input.published)) {
    if (versions.includes(version)) {
      problems.push(`${name} ${version} is already on ${REGISTRY[language]}`)
    }
  }
  return problems
}
