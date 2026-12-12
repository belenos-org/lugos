// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-licences.ts — exits 1 and lists every violation: over the installed tree
// (FR-6), then over each package's runtime closure computed from bun.lock (FR-SB2), then over the
// Python tree: python/uv.lock and both installed environments, and over the Rust tree: the
// `cargo metadata` output install writes (FR-LANG34); then over the closure each Python
// distribution's and each crate's SBOM lists (ADR 0018, amendment of 2026-12-08).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  checkClosureLicences,
  checkLicences,
  entriesFromBunReport,
  formatClosureViolation,
  namesFromBunLock,
} from './lib/licences.ts'
import {
  checkPythonClosureLicences,
  checkPythonLicences,
  lockedPythonPackages,
  readEnvironment,
} from './lib/licences-python.ts'
import {
  checkCrateClosureLicences,
  checkRustLicences,
  METADATA_ALL_FEATURES_PATH,
  optionalNetworkProblems,
  readCargoMetadata,
} from './lib/licences-rust.ts'
import { closureOf, parseLock, storeLicences, workspaceNames } from './lib/sbom.ts'
import {
  type CargoMetadata,
  cargoMembers,
  parseUvLock,
  pythonClosure,
  rustClosure,
  uvLicences,
  uvMembers,
} from './lib/sbom-ports.ts'

const report = JSON.parse(execFileSync('bun', ['pm', 'licenses', '--json'], { encoding: 'utf8' }))
const entries = entriesFromBunReport(report)
const lockText = readFileSync('bun.lock', 'utf8')
const violations = checkLicences(entries, namesFromBunLock(lockText))

const lock = parseLock(lockText)
const closures = workspaceNames(lock).map((name) => closureOf(lock, name, storeLicences('.', lock)))
const closureViolations = checkClosureLicences(closures)
for (const violation of closureViolations) {
  console.error(`licence: ${formatClosureViolation(violation)}`)
}

for (const { name, reason } of violations) console.error(`licence: ${name}: ${reason}`)
console.log(
  `licences: ${entries.length} installed packages checked, ${violations.length} violation(s)`,
)
console.log(
  `licences: ${closures.length} package closures checked, ${closureViolations.length} violation(s)`,
)

const pythonLocked = lockedPythonPackages(readFileSync('python/uv.lock', 'utf8'))
const pythonViolations = checkPythonLicences(pythonLocked, [
  await readEnvironment('python/.venv'),
  await readEnvironment('python/.venv-3.14'),
])
for (const { package: name, version, reason } of pythonViolations) {
  console.error(`licence: python ${name}${version === '' ? '' : `@${version}`}: ${reason}`)
}
console.log(
  `licences: ${pythonLocked.length} locked Python packages checked, ${pythonViolations.length} violation(s)`,
)

const rust = await readCargoMetadata('.', METADATA_ALL_FEATURES_PATH)
// ADR 0022, section 5: `ureq` passes the deny-list only as provider-http's optional dependency.
const network = optionalNetworkProblems(
  rust.problem === null && rust.packages.length > 0
    ? JSON.parse(readFileSync(METADATA_ALL_FEATURES_PATH, 'utf8'))
    : {},
)
const rustViolations = [...network.problems, ...checkRustLicences(rust.packages, network.allowed)]
if (rust.problem !== null) console.error(`licence: rust: ${rust.problem}`)
for (const { package: name, version, reason } of rustViolations) {
  console.error(`licence: rust ${name}@${version}: ${reason}`)
}
console.log(
  `licences: ${rust.packages.length} Rust packages checked, ${rustViolations.length} violation(s)`,
)
const venv = await readEnvironment('python/.venv')
const uvPackages = parseUvLock(readFileSync('python/uv.lock', 'utf8'))
const pythonClosures = uvMembers(uvPackages).map((name) =>
  pythonClosure(uvPackages, name, uvLicences('.', uvPackages, venv.dists ?? [])),
)
const cargoMetadata: CargoMetadata | null =
  rust.problem === null && rust.packages.length > 0
    ? JSON.parse(readFileSync(METADATA_ALL_FEATURES_PATH, 'utf8'))
    : null
const crateClosures =
  cargoMetadata === null
    ? []
    : cargoMembers(cargoMetadata).map(({ name }) => rustClosure(cargoMetadata, name))
const portViolations = [
  ...checkPythonClosureLicences(pythonClosures),
  ...checkCrateClosureLicences(crateClosures),
]
for (const violation of portViolations) {
  console.error(`licence: ${formatClosureViolation(violation)}`)
}
console.log(
  `licences: ${pythonClosures.length} Python and ${crateClosures.length} Rust package closures checked, ${portViolations.length} violation(s)`,
)

process.exitCode =
  violations.length === 0 &&
  portViolations.length === 0 &&
  closureViolations.length === 0 &&
  pythonViolations.length === 0 &&
  rust.problem === null &&
  rustViolations.length === 0
    ? 0
    : 1
