// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The A2UI oracle judges the surfaces the reader conversation streams, against the example's own
// catalogue: what `checkMessages` accepts in FR-E2, the official validator accepts too. The
// oracle defines globals on import, so it lives only in *.oracle.test.ts files (ADR 0006,
// section 2).
import { Catalog as OracleCatalog, validatePayload } from '@a2ui/agent'
import { describe, expect, it } from 'vitest'
import { render } from './blocks.ts'
import { catalogDocument } from './catalog.ts'
import { runReaderGoldenSet } from './golden.ts'

const oracle = OracleCatalog.fromJson(catalogDocument)

/** The oracle's verdict: undefined when it accepts, else the message of what it threw. */
function oracleVerdict(payload: unknown): string | undefined {
  try {
    validatePayload([oracle], payload)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

describe('reader-conversation surfaces against the A2UI oracle', () => {
  it('given the surfaces streamed by the golden set with and without the guard, when the oracle validates each against the example catalogue, then it accepts every one', async () => {
    const payloads = [
      ...(await runReaderGoldenSet({ grounded: true })).payloads,
      ...(await runReaderGoldenSet({ grounded: false })).payloads,
    ]
    expect(payloads.length).toBeGreaterThan(60)
    expect(payloads.map(oracleVerdict)).toEqual(payloads.map(() => undefined))

    // The oracle is not vacuous: a citation without its passage id is refused.
    const planted = render([{ type: 'citation', passageId: 'loans#0' }], { surfaceId: 's' })
    const broken = JSON.parse(
      JSON.stringify(planted.a2ui_operations).replace('"passageId":"loans#0"', '"label":"x"'),
    )
    expect(oracleVerdict(broken)).toBeDefined()
  })
})
