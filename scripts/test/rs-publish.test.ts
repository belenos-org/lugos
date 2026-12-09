// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// lugos-6g4: each packaged crate names its README and the repository, and requires every other
// lugos crate at its own version, so the crates publish and resolve in lockstep.
import { describe, expect, it } from 'vitest'
import { publishProblems, REPOSITORY } from '../lib/rs-publish.ts'

const ARCHIVE = 'lugos-hitl-0.1.0.crate'

const manifest = (fields: string, dependencies: string) => `[package]
edition = "2024"
name = "lugos-hitl"
version = "0.1.0"
${fields}
license = "CECILL-C"

[lib]
name = "lugos_hitl"
path = "src/lib.rs"
${dependencies}`

const FIELDS = `readme = "README.md"\nrepository = "${REPOSITORY}"`
const DEPENDENCIES = `
[dependencies.futures]
version = "0.3.34"

[dependencies.lugos-core]
version = "0.1.0"

[dev-dependencies.lugos-testing]
version = "0.1.0"
`

describe('publishProblems', () => {
  it('accepts a manifest with its README, the repository and lugos crates at its own version', () => {
    expect(publishProblems(ARCHIVE, manifest(FIELDS, DEPENDENCIES))).toEqual([])
  })

  it('names a missing README and a missing or other repository', () => {
    expect(publishProblems(ARCHIVE, manifest('license-file = "x"', DEPENDENCIES))).toEqual([
      `${ARCHIVE}: Cargo.toml has readme no value, not "README.md"`,
      `${ARCHIVE}: Cargo.toml has repository no value, not "${REPOSITORY}"`,
    ])
    const other = `readme = "README.md"\nrepository = "https://example.org/fork"`
    expect(publishProblems(ARCHIVE, manifest(other, DEPENDENCIES))).toEqual([
      `${ARCHIVE}: Cargo.toml has repository "https://example.org/fork", not "${REPOSITORY}"`,
    ])
  })

  it('names a lugos requirement that is missing or not the crate version, in any dependency table', () => {
    const dependencies = `
[dependencies.lugos-core]
version = ">=0.1.0"

[dev-dependencies.lugos-testing]
path = "../testing"

[target."cfg(unix)".dependencies.lugos-tools]
version = "0.2.0"

[dependencies.futures]
version = "*"
`
    expect(publishProblems(ARCHIVE, manifest(FIELDS, dependencies))).toEqual([
      `${ARCHIVE}: requires lugos-core ">=0.1.0", not "0.1.0"`,
      `${ARCHIVE}: requires lugos-testing with no version, not "0.1.0"`,
      `${ARCHIVE}: requires lugos-tools "0.2.0", not "0.1.0"`,
    ])
  })

  it('names a registry requirement pinned to one version, which a yank or another crate breaks', () => {
    const dependencies = `
[dependencies.serde]
version = "=1.0.229"
features = ["derive"]

[dependencies.unicode-normalization]
version = ">=0.1.25, <0.1.26"

[dev-dependencies.futures]
version = "0.3.34"

[dependencies.lugos-core]
version = "0.1.0"
`
    expect(publishProblems(ARCHIVE, manifest(FIELDS, dependencies))).toEqual([
      `${ARCHIVE}: requires serde "=1.0.229": a published crate takes a semver bound, not one version`,
    ])
  })
})
