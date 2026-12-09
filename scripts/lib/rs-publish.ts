// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-6g4: what crates.io needs from each packaged manifest before a first publication.
// Nothing here publishes.

/** The repository every crate names. */
export const REPOSITORY = 'https://github.com/belenos-org/lugos'

/** A lugos dependency table of a normalized manifest, in any of its dependency kinds. */
const LUGOS_TABLE = /^\[(?:target\..+\.)?(?:dev-|build-)?dependencies\.(lugos-[a-z-]+)\]$/

/** The `key = "value"` of a section's text, or undefined. */
const field = (text: string, key: string): string | undefined =>
  new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(text)?.[1]

/**
 * The problems of one archive's normalized `Cargo.toml` for crates.io: it names `README.md` and
 * the repository, and requires every other lugos crate at its own version, so the crates publish
 * and resolve in lockstep. `cargo package` writes each dependency as its own table.
 */
export function publishProblems(archive: string, manifest: string): string[] {
  const sections = manifest.split(/\n(?=\[)/)
  const own = sections.find((section) => section.startsWith('[package]')) ?? ''
  const problems: string[] = []
  for (const [key, expected] of [
    ['readme', 'README.md'],
    ['repository', REPOSITORY],
  ] as const) {
    const value = field(own, key)
    if (value !== expected)
      problems.push(
        `${archive}: Cargo.toml has ${key} ${value === undefined ? 'no value' : `"${value}"`}, not "${expected}"`,
      )
  }
  const version = field(own, 'version')
  for (const section of sections) {
    const name = LUGOS_TABLE.exec(section.split('\n')[0]?.trim() ?? '')?.[1]
    if (name === undefined) continue
    const required = field(section, 'version')
    if (required !== version)
      problems.push(
        `${archive}: requires ${name} ${required === undefined ? 'with no version' : `"${required}"`}, not "${version}"`,
      )
  }
  return problems
}
