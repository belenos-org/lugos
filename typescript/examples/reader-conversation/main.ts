// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Prints the reader conversation's golden-set reports, with and without the grounding guard, as
// Markdown, with the threshold checks: `bun examples/reader-conversation/main.ts`.
import { runReaderGoldenSet } from './golden.ts'

for (const grounded of [true, false]) {
  const { markdown, thresholds, guided, refused } = await runReaderGoldenSet({ grounded })
  console.log(`## ${grounded ? 'With' : 'Without'} the grounding guard\n\n${markdown}`)
  console.log(JSON.stringify({ thresholds, guided, refused }, null, 2))
}
