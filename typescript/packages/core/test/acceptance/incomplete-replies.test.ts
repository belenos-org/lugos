// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { describe, expect, it } from 'vitest'
import type { AgentEvent, FinishReason, ModelStreamPart, Tool } from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { fixedClock, scriptedModel, sequentialIds } from '../support/scripted-model.ts'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/** Runs one reply made of `parts` with a `lookup` tool, and returns its events and tool runs. */
async function runReply(parts: readonly ModelStreamPart[]) {
  const executed: unknown[] = []
  const lookup: Tool = {
    name: 'lookup',
    description: 'Looks something up.',
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: (input) => {
      executed.push(input)
      return 'found'
    },
  }
  const agent = defineAgent({
    name: 'cut',
    model: scriptedModel([parts]),
    tools: [lookup],
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  const run = agent.run('go')
  const events = await collect(run)
  return { events, executed, result: await run.result }
}

const finish = (unified: FinishReason['unified']): ModelStreamPart => ({
  type: 'finish',
  finishReason: { unified },
  usage: { inputTokens: 7, outputTokens: 3 },
})
const terminals = (events: readonly AgentEvent[]) =>
  events.filter((event) => event.type === 'run.finished' || event.type === 'run.error')

describe('incomplete model replies (regression lugos-d9z)', () => {
  for (const reason of ['length', 'content-filter', 'error', 'interrupted'] as const) {
    it(`given a reply whose finish reason is ${reason}, when the stream ends, then the run ends with run.error model_incomplete naming the reason, the reply is charged and its tool call does not run`, async () => {
      const { events, executed, result } = await runReply([
        { type: 'text-delta', delta: 'Partial' },
        { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
        finish(reason),
      ])

      expect(terminals(events)).toEqual([
        {
          type: 'run.error',
          error: {
            name: 'LugosError',
            code: 'model_incomplete',
            message: `the model reply is incomplete (finish reason: ${reason})`,
          },
        },
      ])
      expect(events).toContainEqual({
        type: 'usage',
        usage: { inputTokens: 7, outputTokens: 3 },
      })
      expect(events.some((event) => event.type === 'tool.call')).toBe(false)
      expect(executed).toEqual([])
      expect(result.stopReason).toBeUndefined()
      expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 3 })
    })
  }

  it('given a stream that ends without a finish part, when it ends, then the run ends with run.error model_incomplete and the reply is charged at its worst case', async () => {
    const { events, executed } = await runReply([
      { type: 'text-delta', delta: 'Partial' },
      { type: 'tool-call', callId: 'c1', name: 'lookup', input: '{}' },
    ])

    expect(terminals(events)).toEqual([
      {
        type: 'run.error',
        error: {
          name: 'LugosError',
          code: 'model_incomplete',
          message: 'the model reply is incomplete (no finish part)',
        },
      },
    ])
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'usage',
        usage: expect.objectContaining({ estimated: true }),
      }),
    )
    expect(executed).toEqual([])
  })

  it('given replies that finish with stop, tool-calls or other, when they end, then the run proceeds as before', async () => {
    const stop = await runReply([{ type: 'text-delta', delta: 'Done' }, finish('stop')])
    expect(stop.result).toMatchObject({ stopReason: 'end', output: 'Done' })
    const other = await runReply([{ type: 'text-delta', delta: 'Done' }, finish('other')])
    expect(other.result).toMatchObject({ stopReason: 'end', output: 'Done' })
  })
})
