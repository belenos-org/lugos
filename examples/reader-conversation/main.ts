// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Prints the reader conversation's golden-set summaries, with and without the grounding guard:
// `bun examples/reader-conversation/main.ts`.
import { runReaderGoldenSet } from './golden.ts'

for (const grounded of [true, false]) {
  const { report, guided, refused } = await runReaderGoldenSet({ grounded })
  console.log(JSON.stringify({ grounded, scorers: report.scorers, guided, refused }, null, 2))
}
