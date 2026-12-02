// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure rounds of an input-required call (ADR 0010, section 4): the carries and the server
// requests that no acceptance criterion produces, each ending the call as a value.
// They also hold the Node coverage threshold of packages/mcp/src: the usage tests run against
// dist/, which that coverage does not count (docs/context/usage/mcp.md).
import { isToolElicitation, type JsonValue } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { nextOf, startOf } from '../../src/domain/rounds.ts'

const FORM = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }
const question = { key: 'confirm', message: 'Sure?', requestedSchema: FORM }
const carry = { pending: [question], collected: {}, round: 1 }

const outcomeOf = (step: ReturnType<typeof startOf>) => (step.kind === 'done' ? step.value : step)

describe('rounds', () => {
  it('starts with a plain tools/call when the call carries nothing', () => {
    expect(startOf(undefined, undefined)).toEqual({ kind: 'send', send: { round: 0 } })
  })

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

  it('keeps the requestState and the round for the retry, with every answer', () => {
    const retry = startOf({ ...carry, requestState: 's', round: 3 }, { ok: false })
    expect(retry).toEqual({
      kind: 'send',
      send: {
        round: 3,
        requestState: 's',
        inputResponses: { confirm: { action: 'accept', content: { ok: false } } },
      },
    })
  })

  it('ends with tool_failed for a server request that is not a form elicitation', () => {
    for (const request of ['text', { method: 'elicitation/create' }, { method: 'roots/list' }]) {
      const step = nextOf({ inputRequests: { a: request } }, 0, 10)
      expect(outcomeOf(step), JSON.stringify(request)).toMatchObject({ code: 'tool_failed' })
    }
  })

  it('asks the first question in key order, keeping the others pending', () => {
    const step = outcomeOf(
      nextOf(
        {
          inputRequests: {
            b: { method: 'elicitation/create', params: { message: 'B?', requestedSchema: FORM } },
            a: { method: 'elicitation/create', params: { message: 'A?', requestedSchema: FORM } },
          },
        },
        1,
        10,
      ),
    )
    expect(isToolElicitation(step)).toBe(true)
    expect(step).toMatchObject({
      elicitation: { message: 'A?' },
      carry: { pending: [{ key: 'a' }, { key: 'b' }], collected: {}, round: 2 },
    })
    expect(step).not.toHaveProperty('carry.requestState')
  })
})
