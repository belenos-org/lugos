// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-criteria.ts [root] — exits 1 on a duplicated criterion ID or on a
// criterion of a milestone in exit with no test named `<ID>:` (FR-A3); otherwise lists missing IDs.
import { runCriteriaCheck } from './lib/criteria.ts'

const { exitCode, out, err } = await runCriteriaCheck(process.argv[2] ?? '.')

for (const line of out) console.log(line)
for (const line of err) console.error(line)
process.exitCode = exitCode
