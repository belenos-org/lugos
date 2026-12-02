// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Usage: bun scripts/check-standards.ts [root] — exits 1 when docs/standards.md drifts from the
// code: a row missing, unknown or repeated, an empty cell, an evidence path that does not exist,
// or a pinned version that differs from its source (FR-STD1, FR-STD2); each line names the row.
import { runStandardsCheck } from './lib/standards.ts'

const { exitCode, out, err } = await runStandardsCheck(process.argv[2] ?? '.')

for (const line of out) console.log(line)
for (const line of err) console.error(line)
process.exitCode = exitCode
