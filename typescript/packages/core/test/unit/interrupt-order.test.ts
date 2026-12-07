// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The order of a batch's interrupts (M16, ADR 0020 §2 as amended in T2): the requests raised
// while the tools run are listed in tool-call order with the ids drawn for them in draw order,
// whatever the order in which the tool calls settle; a beforeTool request still comes first.
import { describe, expect, it } from 'vitest'
import type {
  AgentEvent,
  Approvals,
  Elicitation,
  Middleware,
  SerializedRunState,
  Tool,
} from '../../src/index.ts'
import { defineAgent, toolElicitation } from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const form: Elicitation = {
  message: 'Which edition?',
  requestedSchema: { type: 'object', properties: { edition: { type: 'integer' } } },
}

/** Gates held by the tool calls until the test opens them, by batch index. */
function gates(opened = false) {
  const held = new Map<number, () => void>()
  let check = () => {}
  return {
    wait: (at: number) =>
      opened
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            held.set(at, resolve)
            check()
          }),
    /** Resolves once `count` tool calls wait at their gate. */
    holding: (count: number) =>
      new Promise<void>((resolve) => {
        check = () => {
          if (held.size === count) resolve()
        }
        check()
      }),
    open: (at: number) => held.get(at)?.(),
  }
}
type Gates = ReturnType<typeof gates>

const indexOf = (input: unknown) =>
  typeof input === 'object' && input !== null && 'at' in input && typeof input.at === 'number'
    ? input.at
    : -1

/** `approve` needs approval, `ask` returns an ask until answered, `look` returns a value. */
function tools(gate: Gates): Tool[] {
  const base = { description: 'Works.', inputSchema: { type: 'object' } }
  return [
    {
      ...base,
      name: 'approve',
      effect: 'write',
      needsApproval: async (input) => {
        await gate.wait(indexOf(input))
        return true
      },
      execute: () => 'approved',
    },
    {
      ...base,
      name: 'ask',
      effect: 'read',
      execute: async (input, ctx) => {
        await gate.wait(indexOf(input))
        return ctx.answer === undefined ? toolElicitation(form) : { answered: ctx.answer }
      },
    },
    {
      ...base,
      name: 'look',
      effect: 'read',
      execute: async (input) => {
        await gate.wait(indexOf(input))
        return 'seen'
      },
    },
  ]
}

const batchOf = (names: readonly string[]) =>
  toolTurn(names.map((name, at) => [`c${at}`, name, JSON.stringify({ at })] as const))

const permutations = (items: readonly number[]): number[][] =>
  items.length === 0
    ? [[]]
    : items.flatMap((item) =>
        permutations(items.filter((other) => other !== item)).map((rest) => [item, ...rest]),
      )

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

/**
 * Runs the batch, its gated tool calls settling in `order`, until the run interrupts. A group of
 * indexes in `order` opens its gates at once, so its tool calls settle together.
 */
async function interrupted(
  names: readonly string[],
  order: readonly (number | readonly number[])[],
  middleware: Middleware[] = [],
) {
  const gate = gates()
  const agent = defineAgent({
    name: 'a',
    model: scriptedModel([batchOf(names)]),
    tools: tools(gate),
    middleware,
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  const run = agent.run('Go')
  const events = collect(run)
  await gate.holding(order.flat().length)
  for (const group of order) {
    for (const at of [group].flat()) gate.open(at)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { events: await events, state: (await run.result).state }
}

/** The request id and tool call id of each `interrupt` event. */
const asked = (events: readonly AgentEvent[]) =>
  events.flatMap((event) =>
    event.type === 'interrupt' ? [[event.request.call?.callId, event.request.requestId]] : [],
  )

/** Resumes an interrupted run, answering every request approved, with content for an ask. */
async function resumed(state: SerializedRunState | undefined) {
  if (state === undefined) throw new Error('the run did not interrupt')
  const approvals: Approvals = Object.fromEntries(
    state.approvals.map((request) => [
      request.requestId,
      request.elicitation
        ? { answer: 'approved', content: { edition: 2 } }
        : { answer: 'approved' },
    ]),
  )
  const agent = defineAgent({
    name: 'a',
    model: scriptedModel([textTurn(['Done.'])]),
    tools: tools(gates(true)),
    budget: { maxSteps: 3 },
    clock: fixedClock(),
    ids: sequentialIds('resumed-'),
  })
  return collect(agent.run(undefined, { resume: state, approvals }))
}

describe('the order of a batch interrupts', () => {
  it('FR-FU3: given a batch of three tool calls whose calls 0 and 2 raise a request while the tools run (two needsApproval tools, two returned asks, a needsApproval on call 0 and a returned ask on call 2), each settling in every one of the six completion orders through gated tools, when the run interrupts, then the interrupt events, approvals and pendingToolCalls list call 0 before call 2 with the first-drawn id on call 0, the state and events are byte-identical across the six orders, and a resume that answers both by id runs to its end', async () => {
    for (const names of [
      ['approve', 'look', 'approve'],
      ['ask', 'look', 'ask'],
      ['approve', 'look', 'ask'],
    ]) {
      const runs = []
      for (const order of permutations([0, 1, 2])) runs.push(await interrupted(names, order))
      const [first] = runs
      if (first === undefined) throw new Error('no run')
      const label = names.join(', ')
      // id-1 is the run's, id-2 the model call's: the two requests draw id-3, then id-4.
      expect(asked(first.events), label).toEqual([
        ['c0', 'id-3'],
        ['c2', 'id-4'],
      ])
      expect(
        first.state?.approvals.map((request) => request.call?.callId),
        label,
      ).toEqual(['c0', 'c2'])
      expect(
        first.state?.pendingToolCalls.map((call) => call.callId),
        label,
      ).toEqual(['c0', 'c2'])
      for (const run of runs) {
        expect(JSON.stringify(run.events), label).toBe(JSON.stringify(first.events))
        expect(JSON.stringify(run.state), label).toBe(JSON.stringify(first.state))
      }
      const done = await resumed(first.state)
      expect(done.at(-1), label).toEqual({
        type: 'run.finished',
        stopReason: 'end',
        output: 'Done.',
      })
    }
  })

  it('FR-FU3: given the same three batches whose gated tool calls settle together, every gate opened at once in each of the six orders, and one gate then the other two at once, and two at once then the third, when the run interrupts, then call 0 gets the first-drawn id and the state and events are byte-identical to those of the tool calls settling one at a time', async () => {
    for (const names of [
      ['approve', 'look', 'approve'],
      ['ask', 'look', 'ask'],
      ['approve', 'look', 'ask'],
    ]) {
      const label = names.join(', ')
      const apart = await interrupted(names, [0, 1, 2])
      expect(asked(apart.events), label).toEqual([
        ['c0', 'id-3'],
        ['c2', 'id-4'],
      ])
      for (const each of permutations([0, 1, 2])) {
        const [first, rest] = [each.slice(0, 1), each.slice(1)]
        const [pair, last] = [each.slice(0, 2), each.slice(2)]
        for (const order of [[each], [...first, rest], [pair, ...last]]) {
          const together = await interrupted(names, order)
          const how = `${label} / ${JSON.stringify(order)}`
          expect(JSON.stringify(together.events), how).toBe(JSON.stringify(apart.events))
          expect(JSON.stringify(together.state), how).toBe(JSON.stringify(apart.state))
        }
      }
    }
  })

  it('FR-FU3: given a batch with a beforeTool interrupt on call 2 and a needsApproval on call 0, and a batch with one request, when each interrupts in every completion order, then the beforeTool request comes first with the id drawn at its consult and the single request keeps its id, as before', async () => {
    const holdLast: Middleware = {
      beforeTool: (_ctx, call) =>
        call.callId === 'c2' ? { kind: 'interrupt', reason: 'May I?' } : { kind: 'proceed' },
    }
    for (const order of permutations([0, 1])) {
      const mixed = await interrupted(['approve', 'look', 'look'], order, [holdLast])
      expect(asked(mixed.events)).toEqual([
        ['c2', 'id-3'],
        ['c0', 'id-4'],
      ])
      const single = await interrupted(['approve', 'look'], order)
      expect(single.state?.approvals).toEqual([
        {
          requestId: 'id-3',
          reason: 'approve needs approval',
          call: { callId: 'c0', name: 'approve', input: '{"at":0}' },
          effect: 'write',
        },
      ])
    }
  })
})
