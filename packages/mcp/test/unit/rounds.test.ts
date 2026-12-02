// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rounds of an input-required call (ADR 0010, section 4): a carry that lugos did not
// write, or an approved answer without content, ends the call as a value. No public seam
// produces either (a stored state edited by hand aside, and core refuses an elicitation approved
// without content), so this internal test guards them; the usage tests show the rounds.
import type { JsonValue } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { startOf } from '../../src/domain/rounds.ts'

const FORM = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }
const question = { key: 'confirm', message: 'Sure?', requestedSchema: FORM }
const carry = { pending: [question], collected: {}, round: 1 }

const outcomeOf = (step: ReturnType<typeof startOf>) => (step.kind === 'done' ? step.value : step)

describe('rounds', () => {
  it('ends with tool_failed for a carry lugos did not write', () => {
    const broken: readonly JsonValue[] = [
      'text',
      { ...carry, round: 'one' },
      { ...carry, collected: [] },
      { ...carry, pending: [] },
      { ...carry, pending: 'confirm' },
      { ...carry, pending: [question, { key: 'other' }] },
      { ...carry, pending: [{ ...question, requestedSchema: 'form' }] },
      { ...carry, pending: [{ ...question, key: 1 }] },
      { ...carry, requestState: 7 },
    ]
    for (const value of broken) {
      expect(outcomeOf(startOf(value, { ok: true })), JSON.stringify(value)).toMatchObject({
        code: 'tool_failed',
      })
    }
  })

  it('ends with input_invalid when an approved answer has no content', () => {
    expect(outcomeOf(startOf(carry, undefined))).toMatchObject({ code: 'input_invalid' })
  })
})
