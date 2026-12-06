// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-criteria.ts [root] — exits 1 on a duplicated criterion ID or on a
// criterion of a milestone in exit with no test named `<ID>:` (FR-A3); otherwise lists missing IDs.
// The language implementations' test titles count as ADR 0018, section 8 says (FR-LANG36).
import { runLanguageCriteriaCheck } from './lib/criteria-languages.ts'
import { referenceLayout } from './lib/layout.ts'

const { exitCode, out, err } = await runLanguageCriteriaCheck(
  referenceLayout(process.argv[2] ?? process.cwd()),
)

for (const line of out) console.log(line)
for (const line of err) console.error(line)
process.exitCode = exitCode
