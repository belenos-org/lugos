// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-UI6: the pure `render` functions of both examples, swept over seeded inputs, give only
// surfaces that `checkMessages` and the A2UI oracle both accept, each against its example's own
// catalogue. The oracle defines globals on import, so it lives only in *.oracle.test.ts files
// (ADR 0006, section 2).
import { Catalog as OracleCatalog, validatePayload } from '@a2ui/agent'
import { type Catalog, checkMessages } from '@lugos/a2ui'
import type { JsonValue } from '@lugos/core'
import { type SeededRandom, seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type Block, render } from '../reader-conversation/blocks.ts'
import {
  catalog as readerCatalog,
  catalogDocument as readerDocument,
} from '../reader-conversation/catalog.ts'
import { catalog as summaryCatalog, catalogDocument as summaryDocument } from './catalog.ts'
import { type ApprovalView, approvalSurface } from './surface.ts'

const PER_EXAMPLE = 50

type Oracle = ReturnType<typeof OracleCatalog.fromJson>
const readerOracle = OracleCatalog.fromJson(readerDocument)
const summaryOracle = OracleCatalog.fromJson(summaryDocument)

/** Texts that stress escaping and look-alikes: quotes, line breaks, U+2028, a binding as text. */
const FRAGMENTS = [
  'Loans last four weeks.',
  'Prêts « longs » : 4 semaines',
  'line\nbreak',
  'tab\tand "quotes"',
  'separator\u2028here',
  '{"@path":"/summary"}',
  '😀 emoji',
  '<b>not markup</b>',
  'root',
  ' ',
]

function text(random: SeededRandom): string {
  const parts = Array.from({ length: random.int(1, 3) }, () => random.pick(FRAGMENTS))
  return parts.join(' ')
}

function readerBlocks(random: SeededRandom): Block[] {
  const kinds: readonly ((random: SeededRandom) => Block)[] = [
    (r) => ({ type: 'paragraph', text: text(r) }),
    (r) => ({
      type: 'citation',
      passageId: `${r.pick(['loans', 'fines', 'hours'])}#${r.int(0, 9)}`,
    }),
    (r) => ({ type: 'abstention', text: text(r) }),
  ]
  return Array.from({ length: random.int(1, 8) }, () => random.pick(kinds)(random))
}

function approvalView(random: SeededRandom, index: number): ApprovalView {
  const input: JsonValue = random.pick([
    { summary: text(random) },
    { summary: text(random), extra: random.int(0, 9) },
    { summary: 42 },
    text(random),
    null,
  ])
  const requestId = random.pick([`req-${index}`, `request ${text(random)}`, String(index)])
  return random.next() < 0.5
    ? { requestId, input }
    : { requestId, input, requestReason: text(random) }
}

/** The oracle's verdict: undefined when it accepts, else the message of what it threw. */
function oracleVerdict(oracle: Oracle, payload: unknown): string | undefined {
  try {
    validatePayload([oracle], payload)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The payloads that `checkMessages` or the oracle refuse, with their verdicts. */
function refused(catalog: Catalog, oracle: Oracle, payloads: readonly unknown[]) {
  return payloads.flatMap((payload, index) => {
    const errors = checkMessages(catalog, payload)
    const verdict = oracleVerdict(oracle, payload)
    return errors.length === 0 && verdict === undefined ? [] : [{ index, errors, verdict }]
  })
}

describe('rendered surfaces of both examples', () => {
  it('FR-UI6: given the render functions of both examples and 50 block trees each, generated with seededRandom, when every rendered payload is checked, then checkMessages returns [] and the oracle accepts it, for 100 of 100 payloads', () => {
    const readerRandom = seededRandom(6)
    const reader = Array.from(
      { length: PER_EXAMPLE },
      (_, index) =>
        render(readerBlocks(readerRandom), { surfaceId: `answer-${index}` }).a2ui_operations,
    )
    const summaryRandom = seededRandom(66)
    const summary = Array.from(
      { length: PER_EXAMPLE },
      (_, index) => approvalSurface(approvalView(summaryRandom, index)).a2ui_operations,
    )

    expect(reader.length + summary.length).toBe(100)
    expect(refused(readerCatalog, readerOracle, reader)).toEqual([])
    expect(refused(summaryCatalog, summaryOracle, summary)).toEqual([])

    // Neither judge is vacuous: a button without its required label is refused by both.
    const broken = JSON.parse(JSON.stringify(summary[0]).replace('"label":"Approve",', ''))
    expect(checkMessages(summaryCatalog, broken)).not.toEqual([])
    expect(oracleVerdict(summaryOracle, broken)).toBeDefined()
  })
})
