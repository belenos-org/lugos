// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure parts of the grounding guard and its middleware.
import type { AssistantMessage, JsonValue, Message, StepContext } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { groundingFeedback, retrievedIds, ungrounded } from '../../src/domain/grounding.ts'
import { groundedCitations } from '../../src/runtime/grounding.ts'

const passage = (id: JsonValue) => ({
  id,
  documentId: 'd',
  content: 'Some text.',
  similarity: 0.9,
  source: {},
})
const result = (name: string, output: JsonValue, kind: 'value' | 'error' = 'value'): Message => ({
  role: 'tool',
  content: [{ type: 'tool-result', callId: `call-${name}`, name, kind, output }],
})

describe('retrievedIds', () => {
  it('collects the passage ids of every citation-shaped result of the tool, edited ones unwrapped', () => {
    const messages: Message[] = [
      { role: 'system', content: 'Answer from passages.' },
      { role: 'user', content: [{ type: 'text', text: 'a#0 b#0' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'c#0' }] },
      result('search', { abstain: false, passages: [passage('a#0'), passage('b#0')] }),
      result('search', {
        editedInput: { query: 'x' },
        output: { abstain: false, passages: [passage('e#0')] },
      }),
      result('search', { abstain: true, passages: [] }),
    ]
    expect([...retrievedIds(messages, 'search')]).toEqual(['a#0', 'b#0', 'e#0'])
  })

  it('retrieves nothing from other tools, truncated, malformed, error or guided results', () => {
    const shown = { abstain: false, passages: [passage('a#0')] }
    const messages: Message[] = [
      result('other', shown),
      result('search', { truncated: true, originalBytes: 900, preview: JSON.stringify(shown) }),
      result('search', { passages: [passage('b#0')] }),
      result('search', { abstain: false, passages: 'c#0' }),
      result('search', { abstain: false, passages: [passage(7), 'd#0', null] }),
      result('search', { editedInput: 'x', output: null }),
      result('search', { code: 'tool_failed', message: 'f#0' }, 'error'),
      result('search', 'Search again for g#0.'),
    ]
    expect([...retrievedIds(messages, 'search')]).toEqual([])
    expect([...retrievedIds(messages, 'other')]).toEqual(['a#0'])
  })
})

describe('ungrounded', () => {
  it('keeps the distinct cited ids that were not retrieved, in citation order', () => {
    const retrieved = new Set(['a#0'])
    expect(ungrounded(['c#0', 'a#0', 'b#0', 'c#0'], retrieved)).toEqual(['c#0', 'b#0'])
    expect(ungrounded([], retrieved)).toEqual([])
  })

  it('names the ids as JSON strings in the default feedback', () => {
    const feedback = groundingFeedback(['b#0', 'a "quoted" id'], 'lookup')
    expect(feedback).toContain('"b#0", "a \\"quoted\\" id"')
    expect(feedback).toContain('lookup')
  })
})

describe('groundedCitations', () => {
  const reply: AssistantMessage = { role: 'assistant', content: [{ type: 'text', text: 'x' }] }
  const ctx = (messages: readonly Message[]): StepContext => ({
    runId: 'run-1',
    step: 2,
    messages,
    usage: { inputTokens: 0, outputTokens: 0 },
    context: undefined,
  })
  const retrieved = [result('lookup', { abstain: false, passages: [passage('a#0')] })]

  it('proceeds when every cited id was retrieved, or nothing is cited', async () => {
    const guard = groundedCitations({ cited: () => ['a#0', 'a#0'], tool: 'lookup' })
    expect(await guard.afterModel?.(ctx(retrieved), reply)).toEqual({ kind: 'proceed' })
    const silent = groundedCitations({ cited: () => [] })
    expect(await silent.afterModel?.(ctx([]), reply)).toEqual({ kind: 'proceed' })
  })

  it('guides with the default feedback, which reads the search tool by default', async () => {
    const guard = groundedCitations({ cited: () => ['a#0', 'b#0'] })
    expect(await guard.afterModel?.(ctx(retrieved), reply)).toEqual({
      kind: 'guide',
      feedback: groundingFeedback(['a#0', 'b#0'], 'search'),
    })
  })

  it("guides with the caller's feedback, given the ungrounded ids", async () => {
    const guard = groundedCitations({
      cited: (message) => (message === reply ? ['a#0', 'b#0'] : []),
      tool: 'lookup',
      feedback: (ids) => `Not retrieved: ${ids.join(' ')}`,
    })
    expect(await guard.afterModel?.(ctx(retrieved), reply)).toEqual({
      kind: 'guide',
      feedback: 'Not retrieved: b#0',
    })
    expect(Object.keys(guard)).toEqual(['afterModel'])
  })
})
