// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/report-size.ts — prints each package's packed files, gzip size and non-test
// line count (FR-D3), then each Python package's and Rust crate's non-test lines (FR-LANG38).
// Above an NFR-3 target it warns but does not fail; a Python package or Rust crate with no size
// target, or a wave-3 or wave-4 one above its tripwire, fails it, named with its number (FR-PRT3,
// ADR 0021 §9; FR-PRO2, ADR 0024 §6). Build first.

import { referenceLayout } from './lib/layout.ts'
import { formatSizes, measureWorkspace, SIZE_TARGETS } from './lib/size.ts'
import {
  formatLanguageSizes,
  languageSizeFailures,
  measurePython,
  measureRust,
  SIZE_TARGETS_PY,
  SIZE_TARGETS_RS,
  SIZE_TRIPWIRES_PY,
  SIZE_TRIPWIRES_RS,
} from './lib/size-languages.ts'

const { report, warnings } = formatSizes(
  await measureWorkspace(referenceLayout(process.cwd()), SIZE_TARGETS),
)
const python = await measurePython(process.cwd(), SIZE_TARGETS_PY)
const rust = await measureRust(process.cwd(), SIZE_TARGETS_RS)
const languages = formatLanguageSizes([...python, ...rust])
const failures = [
  ...languageSizeFailures(python, SIZE_TRIPWIRES_PY),
  ...languageSizeFailures(rust, SIZE_TRIPWIRES_RS),
]

for (const line of [...report, ...languages.report]) console.log(`size: ${line}`)
for (const warning of [...warnings, ...languages.warnings])
  console.warn(`size: warning: ${warning}`)
for (const failure of failures) console.error(`size: error: ${failure}`)
if (failures.length > 0) process.exitCode = 1
