// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/report-size.ts — prints each package's packed files, gzip size and non-test
// line count (FR-D3), then each Python package's and Rust crate's non-test lines (FR-LANG38).
// Above an NFR-3 target it warns but does not fail. Build first.

import { referenceLayout } from './lib/layout.ts'
import { formatSizes, measureWorkspace, SIZE_TARGETS } from './lib/size.ts'
import {
  formatLanguageSizes,
  measurePython,
  measureRust,
  SIZE_TARGETS_PY,
  SIZE_TARGETS_RS,
} from './lib/size-languages.ts'

const { report, warnings } = formatSizes(
  await measureWorkspace(referenceLayout(process.cwd()), SIZE_TARGETS),
)
const languages = formatLanguageSizes([
  ...(await measurePython(process.cwd(), SIZE_TARGETS_PY)),
  ...(await measureRust(process.cwd(), SIZE_TARGETS_RS)),
])

for (const line of [...report, ...languages.report]) console.log(`size: ${line}`)
for (const warning of [...warnings, ...languages.warnings])
  console.warn(`size: warning: ${warning}`)
