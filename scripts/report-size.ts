// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/report-size.ts — prints each package's packed files, gzip size and non-test
// line count (FR-D3). Above an NFR-3 target it warns but does not fail. Build first.
import { formatSizes, measureWorkspace, SIZE_TARGETS } from './lib/size.ts'

const { report, warnings } = formatSizes(await measureWorkspace(process.cwd(), SIZE_TARGETS))

for (const line of report) console.log(`size: ${line}`)
for (const warning of warnings) console.warn(`size: warning: ${warning}`)
