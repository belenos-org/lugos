// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-licences.ts — exits 1 and lists every violation (FR-6).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { checkLicences, entriesFromBunReport, namesFromBunLock } from './lib/licences.ts'

const report = JSON.parse(execFileSync('bun', ['pm', 'licenses', '--json'], { encoding: 'utf8' }))
const entries = entriesFromBunReport(report)
const violations = checkLicences(entries, namesFromBunLock(readFileSync('bun.lock', 'utf8')))

for (const { name, reason } of violations) console.error(`licence: ${name}: ${reason}`)
console.log(
  `licences: ${entries.length} installed packages checked, ${violations.length} violation(s)`,
)
process.exitCode = violations.length === 0 ? 0 : 1
