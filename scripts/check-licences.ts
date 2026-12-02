// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-licences.ts — exits 1 and lists every violation: over the installed tree
// (FR-6), then over each package's runtime closure computed from bun.lock (FR-SB2).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  checkClosureLicences,
  checkLicences,
  entriesFromBunReport,
  formatClosureViolation,
  namesFromBunLock,
} from './lib/licences.ts'
import { closureOf, parseLock, storeLicences, workspaceNames } from './lib/sbom.ts'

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
process.exitCode = violations.length === 0 && closureViolations.length === 0 ? 0 : 1
