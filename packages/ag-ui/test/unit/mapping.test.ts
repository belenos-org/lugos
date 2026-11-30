// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure mapping beyond FR-AG1 to FR-AG3: interrupt outcomes, failures without a code,
// consecutive messages and events that map to nothing.
import type { AgentEvent } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { aguiEvents } from '../../src/index.ts'
import { typesOf } from '../support/client.ts'
import { collect, reply, scripted, tool } from '../support/runs.ts'

const IDS = { threadId: 't1', runId: 'r1' }
const INSTRUCTIONS = 'SENTINEL-instructions-5d1e'

describe('aguiEvents', () => {
  it('ends an interrupted run with one interrupt per request, its recorded expiry and effect', async () => {
    const publish = { ...tool('publish'), effect: 'write' as const, needsApproval: true }
    const { agent } = scripted([reply(['Publishing.'], [{ callId: 'call-1', name: 'publish' }])], {
      instructions: INSTRUCTIONS,
      tools: [publish],
    })
    const events = await collect(agent.run('Publish it'))
    const requests = events.flatMap((event) => (event.type === 'interrupt' ? [event.request] : []))
    expect(requests).toHaveLength(1)
    const requestId = requests[0]?.requestId ?? ''
    const mapped = aguiEvents(events, {
      ...IDS,
      interrupts: { [requestId]: { expiresAt: '2200-01-02T00:00:00.000Z' } },
    })
    expect(mapped.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: requestId,
            reason: 'tool_approval',
            message: requests[0]?.reason,
            toolCallId: 'call-1',
            expiresAt: '2200-01-02T00:00:00.000Z',
            metadata: { lugos: { effect: 'write' } },
          },
        ],
      },
      metadata: { lugos: { stopReason: 'interrupted' } },
    })
    expect(JSON.stringify(mapped)).not.toContain(INSTRUCTIONS)
  })

  it('gives a middleware interrupt the approval reason, without a tool call or an effect', async () => {
    const { agent } = scripted([], {
      middleware: [{ beforeModel: () => ({ kind: 'interrupt', reason: 'Check first.' }) }],
    })
    const mapped = aguiEvents(await collect(agent.run('Go')), IDS)
    const last = mapped.at(-1)
    expect(last?.type === 'RUN_FINISHED' && last.outcome).toEqual({
      type: 'interrupt',
      interrupts: [{ id: expect.any(String), reason: 'approval', message: 'Check first.' }],
    })
  })

  it('fails with a generic message when the error has no code, and maps object deltas to nothing', () => {
    const events: AgentEvent[] = [
      { type: 'run.started', runId: 'lugos-1', agent: 'assistant' },
      { type: 'object.delta', messageId: 'm1', partial: {} },
      { type: 'run.error', error: { name: 'Error', message: 'SENTINEL-internal' } },
    ]
    expect(aguiEvents(events, IDS).slice(1)).toEqual([
      {
        type: 'RUN_ERROR',
        message: 'The run failed.',
        usage: [{ inputTokens: 0, outputTokens: 0 }],
      },
    ])
  })

  it('ends a message before the next one starts', () => {
    const events: AgentEvent[] = [
      { type: 'text.delta', messageId: 'm1', delta: 'a' },
      { type: 'text.delta', messageId: 'm2', delta: 'b' },
    ]
    expect(typesOf(aguiEvents(events, IDS))).toEqual([
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
    ])
  })
})
