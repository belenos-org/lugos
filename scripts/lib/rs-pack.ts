// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-LANG29 (ADR 0018, section 8): the `.crate` archives that `cargo package --workspace` writes,
// read back: each holds the licence copies and its README, and its normalized `Cargo.toml` keeps
// the fields of FR-LANG19. Nothing here publishes.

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

/** The usage test targets of an archive (`tests/usage_*.rs`), sorted. */
export function usageTestsOf(files: string[]): string[] {
  return files
    .map((file) => /^[^/]+\/tests\/(usage_[^/]+)\.rs$/.exec(file)?.[1])
    .filter((name): name is string => name !== undefined)
    .sort()
}
