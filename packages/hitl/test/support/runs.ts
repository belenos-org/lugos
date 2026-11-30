// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Interrupted runs through a real agent, and a clock the test moves, for the hitl tests.
import type { AgentEvent, ApprovalStore, Clock, ModelStreamPart, Tool } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

/** A reply that calls the named tools, each with the input `{ "to": "<name>" }`. */
export function toolTurn(...names: readonly string[]): ModelStreamPart[] {
  return [
    ...names.map(
      (name, index): ModelStreamPart => ({
        type: 'tool-call',
        callId: `call-${name}-${index + 1}`,
        name,
        input: JSON.stringify({ to: name }),
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

/** A final text reply. */
export function textTurn(text: string): ModelStreamPart[] {
  return [
    { type: 'text-delta', delta: text },
    {
      type: 'finish',
      finishReason: { unified: 'stop' },
      usage: { inputTokens: 10, outputTokens: 2 },
    },
  ]
}

/** Tools that need approval; each run of one appends its name to `ran`. */
export function approvalTools(names: readonly string[], ran: string[]): Tool[] {
  return names.map((name) => ({
    name,
    description: `Runs ${name}.`,
    inputSchema: { type: 'object' },
    effect: 'external',
    needsApproval: true,
    execute: () => {
      ran.push(name)
      return `${name} done`
    },
  }))
}

/** An agent over the given tools whose scripted model plays `turns`, with ids `<prefix>N`. */
export function scriptedAgent(
  tools: readonly Tool[],
  turns: readonly (readonly ModelStreamPart[])[],
  prefix = 'id-',
) {
  return defineAgent({
    name: 'assistant',
    model: fakeModel(turns),
    tools: [...tools],
    budget: { maxSteps: 6 },
    clock: fixedClock(0),
    ids: sequentialIds(prefix),
  })
}

export async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

export type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

export const interrupts = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

export const runIdOf = (events: readonly AgentEvent[]): string | undefined =>
  events.flatMap((event) => (event.type === 'run.started' ? [event.runId] : []))[0]

export const stopReasonOf = (events: readonly AgentEvent[]) =>
  events.flatMap((event) => (event.type === 'run.finished' ? [event.stopReason] : []))[0]

/** A run of a fresh agent that calls the named tools at once and is interrupted for approval. */
export async function interruptedRun(names: readonly string[], prefix = 'id-') {
  const ran: string[] = []
  const agent = scriptedAgent(approvalTools(names, ran), [toolTurn(...names)], prefix)
  const events = await collect(agent.run('Do it.'))
  const asked = interrupts(events)
  const [first] = asked
  if (first === undefined) throw new Error('the run was not interrupted')
  return { events, asked, first, runId: first.state.runId, ran }
}

/** A clock double that reads the time the test sets. */
export function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  return {
    now: () => time,
    set(next) {
      time = next
    },
  }
}

/** Wraps a store to count `saveRun` calls by run id. */
export function countingSaves(inner: ApprovalStore): ApprovalStore & { readonly saves: string[] } {
  const saves: string[] = []
  return {
    ...inner,
    saves,
    async saveRun(runId, state) {
      saves.push(runId)
      return inner.saveRun(runId, state)
    },
  }
}
