// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Open Responses fold on event sequences the cassettes do not hold (M7 judge, F1 and F2):
// function calls with empty item ids, a done item without arguments, items out of order.
import type { ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import {
  endOfResponses,
  type ResponsesState,
  readResponsesEvent,
  responsesState,
} from '../../src/mapping/responses-stream.ts'

/** Folds `events` and closes the stream; returns its tool-call parts. */
function toolCalls(events: readonly object[]): ModelStreamPart[] {
  let state: ResponsesState = responsesState('open-responses/p')
  for (const event of events) state = readResponsesEvent(state, JSON.stringify(event), 200).state
  return endOfResponses(state).filter((part) => part.type === 'tool-call')
}

const item = (outputIndex: number, callId: string, extra: object = {}) => ({
  type: 'response.output_item.added',
  output_index: outputIndex,
  item: { type: 'function_call', id: '', call_id: callId, name: 'f', arguments: '', ...extra },
})
const delta = (outputIndex: number, text: string) => ({
  type: 'response.function_call_arguments.delta',
  item_id: '',
  output_index: outputIndex,
  delta: text,
})
const completed = { type: 'response.completed', response: { output: [] } }

describe('the Open Responses fold', () => {
  it('keeps the arguments of two function calls apart when their item ids are empty', () => {
    const calls = toolCalls([
      item(0, 'c1'),
      delta(0, '{"a":1}'),
      item(1, 'c2'),
      delta(1, '{"b":2}'),
      completed,
    ])
    expect(calls.map((call) => call.type === 'tool-call' && [call.callId, call.input])).toEqual([
      ['c1', '{"a":1}'],
      ['c2', '{"b":2}'],
    ])
  })

  it('keeps the streamed arguments when the done item carries none', () => {
    const done = { ...item(0, 'c1'), type: 'response.output_item.done' }
    const { arguments: _, ...withoutArguments } = done.item
    const calls = toolCalls([
      item(0, 'c1'),
      delta(0, '{"a":1}'),
      { ...done, item: withoutArguments },
      completed,
    ])
    expect(calls.map((call) => call.type === 'tool-call' && call.input)).toEqual(['{"a":1}'])
  })

  it('emits function calls in output_index order, whatever order their items arrive in', () => {
    const calls = toolCalls([item(2, 'c3'), item(0, 'c1'), item(1, 'c2'), completed])
    expect(calls.map((call) => call.type === 'tool-call' && call.callId)).toEqual([
      'c1',
      'c2',
      'c3',
    ])
  })
})
