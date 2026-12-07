// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Prints the golden-set report as JSON: `bun examples/golden-set/main.ts`.
import { runLibraryGoldenSet } from './run.ts'

const report = await runLibraryGoldenSet()
console.log(JSON.stringify(report.scorers, null, 2))
