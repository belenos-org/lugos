// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/report-size.ts — prints each package's packed files, gzip size and non-test
// line count (FR-D3), then each Python package's non-test lines (FR-LANG38). Above an NFR-3
// target it warns but does not fail. Build first.
import { formatSizes, measureWorkspace, SIZE_TARGETS } from './lib/size.ts'
import { formatLanguageSizes, measurePython, SIZE_TARGETS_PY } from './lib/size-languages.ts'

const { report, warnings } = formatSizes(await measureWorkspace(process.cwd(), SIZE_TARGETS))
const python = formatLanguageSizes(await measurePython(process.cwd(), SIZE_TARGETS_PY))

for (const line of [...report, ...python.report]) console.log(`size: ${line}`)
for (const warning of [...warnings, ...python.warnings]) console.warn(`size: warning: ${warning}`)
