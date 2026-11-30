// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Held text (ADR 0007, section 2): no text reaches an event before `afterModel` decides.
import { describe, expect, it } from 'vitest'
import type {
  AgentConfig,
  AgentEvent,
  Decision,
  Middleware,
  ModelPort,
  ModelStreamPart,
  Tool,
} from '../../src/index.ts'
import { defineAgent } from '../../src/index.ts'
import { fixedClock, scriptedModel, sequentialIds, textTurn } from '../support/scripted-model.ts'

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

const look: Tool = {
  name: 'look',
  description: 'Looks.',
  inputSchema: { type: 'object' },
  effect: 'read',
  execute: () => 'seen',
}

/** A reply streamed in three deltas that calls `look`, with reported usage. */
const replyCalling = (words: readonly string[], callId: string): ModelStreamPart[] => [
  ...words.map((delta) => ({ type: 'text-delta' as const, delta })),
  { type: 'tool-call', callId, name: 'look', input: '{}' },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 9, outputTokens: 3 },
  },
]

/** A middleware whose `afterModel` decides `first` on the first reply, then proceeds. */
function once(first: Decision): Middleware {
  let consulted = 0
  return { afterModel: () => (++consulted === 1 ? first : { kind: 'proceed' }) }
}

function agentOver(
  model: ModelPort,
  setup: Partial<Pick<AgentConfig, 'streamText' | 'middleware'>>,
) {
  return defineAgent({
    name: 'holder',
    model,
    tools: [look],
    budget: { maxSteps: 4 },
    clock: fixedClock(),
    ids: sequentialIds(),
    ...setup,
  })
}

const deltas = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'text.delta' ? [event] : []))
const indexesOf = (events: readonly AgentEvent[], type: AgentEvent['type']) =>
  events.flatMap((event, at) => (event.type === type ? [at] : []))

describe('held text', () => {
  it("FR-HT1: given streamText: 'held', a reply in three deltas calling a tool that afterModel guides, then a second reply in three deltas calling the tool, and the same agent with the default streamText, when it runs, then with 'held' no text.delta carries the first reply's text and the second reply's text comes as one text.delta with its messageId after its usage and before its tool.call; with the default each delta comes as it arrives, before its usage", async () => {
    const script = [
      replyCalling(['Guided ', 'reply ', 'text.'], 'c1'),
      replyCalling(['Kept ', 'reply ', 'text.'], 'c2'),
      textTurn(['Done.']),
    ]
    const guide = () => once({ kind: 'guide', feedback: 'Look again.' })

    const live = await collect(
      agentOver(scriptedModel(script), { middleware: [guide()] }).run('Go.'),
    )
    const liveUsage = indexesOf(live, 'usage')
    expect(deltas(live).map((event) => event.delta)).toEqual([
      'Guided ',
      'reply ',
      'text.',
      'Kept ',
      'reply ',
      'text.',
      'Done.',
    ])
    const liveDeltas = indexesOf(live, 'text.delta')
    for (const at of liveDeltas.slice(0, 3)) expect(at).toBeLessThan(liveUsage[0] ?? -1)
    for (const at of liveDeltas.slice(3, 6)) {
      expect(at).toBeGreaterThan(liveUsage[0] ?? Infinity)
      expect(at).toBeLessThan(liveUsage[1] ?? -1)
    }
    const keptId = deltas(live)[3]?.messageId
    expect(keptId).not.toBe(deltas(live)[0]?.messageId)

    const model = scriptedModel(script)
    const agent = agentOver(model, { streamText: 'held', middleware: [guide()] })
    const held = await collect(agent.run('Go.'))
    const heldDeltas = deltas(held)
    expect(heldDeltas.some((event) => event.delta.includes('Guided'))).toBe(false)
    const kept = heldDeltas.filter((event) => event.delta.includes('Kept'))
    expect(kept).toEqual([{ type: 'text.delta', messageId: keptId, delta: 'Kept reply text.' }])
    const at = kept[0] === undefined ? -1 : held.indexOf(kept[0])
    const usage = indexesOf(held, 'usage')
    expect(at).toBeGreaterThan(usage[1] ?? Infinity)
    expect(at).toBeLessThan(indexesOf(held, 'tool.call')[0] ?? -1)
    expect(usage[0]).toBeLessThan(usage[1] ?? -1)
    expect(held.at(-1)).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Done.' })
  })

  it("FR-HT2: given streamText: 'held', a reply that afterModel denies, a reply that ends with finish reason length and an abort during a text stream, when each runs, then no text.delta is emitted and the runs end with denied, run.error model_incomplete and aborted", async () => {
    const denied = agentOver(scriptedModel([textTurn(['No ', 'way.'])]), {
      streamText: 'held',
      middleware: [once({ kind: 'deny', reason: 'refused' })],
    })
    const deniedEvents = await collect(denied.run('Go.'))
    expect(deltas(deniedEvents)).toEqual([])
    expect(deniedEvents.at(-1)).toEqual({ type: 'run.finished', stopReason: 'denied' })

    const cut: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Cut ' },
      { type: 'text-delta', delta: 'short' },
      {
        type: 'finish',
        finishReason: { unified: 'length' },
        usage: { inputTokens: 9, outputTokens: 3 },
      },
    ]
    const incomplete = agentOver(scriptedModel([cut]), { streamText: 'held' })
    const incompleteEvents = await collect(incomplete.run('Go.'))
    expect(deltas(incompleteEvents)).toEqual([])
    expect(incompleteEvents.at(-1)).toMatchObject({
      type: 'run.error',
      error: { code: 'model_incomplete' },
    })

    const controller = new AbortController()
    const stalling: ModelPort = {
      id: 'test:stalling',
      async *stream(request) {
        yield { type: 'text-delta', delta: 'Hel' }
        controller.abort(new Error('the user left'))
        await new Promise((_, reject) => {
          if (request.signal.aborted) reject(request.signal.reason)
          request.signal.addEventListener('abort', () => reject(request.signal.reason))
        })
      },
    }
    const aborted = agentOver(stalling, { streamText: 'held' })
    const abortedEvents = await collect(aborted.run('Go.', { signal: controller.signal }))
    expect(deltas(abortedEvents)).toEqual([])
    expect(abortedEvents.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
  })
})
