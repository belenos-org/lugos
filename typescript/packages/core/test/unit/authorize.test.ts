// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `authorize` in the core alone (ADR 0030, section 5): its configuration, and what a resume tells
// the model when the input of a call that may have run is refused. The cases of a whole run, with
// its crashes, are in packages/hitl/test/acceptance/authorize.test.ts.
import { describe, expect, it } from 'vitest'
import type { Authorize, Message, ModelPort, SerializedRunState, Tool } from '../../src/index.ts'
import { defineAgent, LugosConfigError } from '../../src/index.ts'
import { savePort } from '../support/save-port.ts'

const budget = { maxSteps: 2 }
const UNKNOWN = 'tool_outcome_unknown'
const allow: Authorize = () => ({ kind: 'proceed' })
const silent: ModelPort = { id: 'test:model', async *stream() {} }

describe('authorize in the core', () => {
  it('given authorize without a time limit, with one that no timer can hold, or a time limit without authorize, when defineAgent is called, then it throws LugosConfigError naming authorizeTimeoutMs', () => {
    const define = (config: { authorize?: Authorize; authorizeTimeoutMs?: number }) => () =>
      defineAgent({ name: 'a', model: silent, budget, ...config })
    for (const config of [
      { authorize: allow },
      ...[0, -1, 1.5, Number.NaN, 2 ** 31].map((authorizeTimeoutMs) => ({
        authorize: allow,
        authorizeTimeoutMs,
      })),
      { authorizeTimeoutMs: 100 },
    ]) {
      expect(define(config)).toThrow(LugosConfigError)
      expect(define(config)).toThrow(/authorizeTimeoutMs/)
    }
    expect(define({ authorize: allow, authorizeTimeoutMs: 2 ** 31 - 1 })().name).toBe('a')
  })

  it('given a call that may have run, when its approved retry or its idempotent rerun no longer passes the validation of its input, then the model reads tool_outcome_unknown, and input_invalid for a call that never started', async () => {
    const call = { callId: 'c1', name: 'pay', input: '{}' }
    const key = 'r:1:0'
    for (const { began, idempotent, code } of [
      { began: true, idempotent: false, code: 'tool_outcome_unknown' },
      { began: true, idempotent: true, code: 'tool_outcome_unknown' },
      { began: false, idempotent: false, code: 'input_invalid' },
    ]) {
      const read: (Message | undefined)[] = []
      const model: ModelPort = {
        id: 'test:model',
        async *stream({ messages }) {
          read.push(messages.at(-1))
          yield { type: 'finish', finishReason: { unified: 'stop' } }
        },
      }
      const pay: Tool = {
        name: 'pay',
        description: 'Pays.',
        inputSchema: { type: 'object' },
        effect: 'external',
        idempotent,
        validate: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate: () => ({ issues: [{ message: 'amount is missing' }] }),
          },
        },
        execute: () => 'paid',
      }
      // Only the retry of a call that is not idempotent was asked as an unknown outcome.
      const retried = began && !idempotent && { outcomeUnknown: { key } }
      const resume: SerializedRunState = {
        version: 1,
        runId: 'r',
        agent: 'a',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'pay' }] },
          { role: 'assistant', content: [{ type: 'tool-call', ...call }] },
        ],
        step: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
        pendingToolCalls: [call],
        toolResults: [],
        approvals: [{ requestId: 'q1', reason: 'pay?', call, effect: 'external', ...retried }],
      }
      const agent = defineAgent({ name: 'a', model, budget, tools: [pay] })
      const durable = savePort({ journal: began ? [{ key }] : [] })
      for await (const _ of agent.run(undefined, {
        resume,
        approvals: { q1: { answer: 'approved' } },
        durable,
      })) {
      }
      expect(read).toMatchObject([{ content: [{ callId: 'c1', output: { code } }] }])
    }
  })

  it('given a form a running tool returned, saved before its reason could say so, when authorize refuses the next start, then the begin in the journal still says that the call may have run; with no begin, it reads denied unless the tool asks no form before its start, and always for a read tool, which has no effect', async () => {
    const call = { callId: 'c1', name: 'book', input: '{}' }
    const elicitation = { message: 'Which day?', requestedSchema: { type: 'object' } }
    for (const { journal, asksFirst, effect, code } of [
      { journal: [{ key: 'r:1:0' }], asksFirst: true, effect: 'external', code: UNKNOWN },
      { journal: [], asksFirst: true, effect: 'external', code: 'denied' },
      { journal: [], asksFirst: false, effect: 'external', code: UNKNOWN },
      { journal: [], asksFirst: false, effect: 'read', code: 'denied' },
    ] as const) {
      const read: (Message | undefined)[] = []
      const model: ModelPort = {
        id: 'test:model',
        async *stream({ messages }) {
          read.push(messages.at(-1))
          yield { type: 'finish', finishReason: { unified: 'stop' } }
        },
      }
      const book: Tool = {
        name: 'book',
        description: 'Books.',
        inputSchema: { type: 'object' },
        effect,
        ...(asksFirst && { elicitation: () => elicitation }),
        execute: () => 'booked',
      }
      const resume: SerializedRunState = {
        version: 1,
        runId: 'r',
        agent: 'a',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'book' }] },
          { role: 'assistant', content: [{ type: 'tool-call', ...call }] },
        ],
        step: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
        pendingToolCalls: [call],
        toolResults: [],
        approvals: [
          {
            requestId: 'q1',
            reason: 'book needs an answer',
            call,
            effect,
            elicitation,
          },
        ],
      }
      const agent = defineAgent({
        name: 'a',
        model,
        budget,
        tools: [book],
        authorize: () => ({ kind: 'deny', reason: 'no' }),
        authorizeTimeoutMs: 100,
      })
      for await (const _ of agent.run(undefined, {
        resume,
        approvals: { q1: { answer: 'approved', content: {} } },
        durable: savePort({ journal }),
      })) {
      }
      expect(read).toMatchObject([{ content: [{ callId: 'c1', output: { code, message: 'no' } }] }])
    }
  })
})
