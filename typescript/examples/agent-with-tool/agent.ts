// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// An agent with one read tool, run offline: a scripted model, a fixed clock and sequential ids.
import { type AgentEvent, defineAgent, type RunResult, type Tool } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

/** The published events per city: in an application, a read from your own store. */
const AGENDA: Readonly<Record<string, readonly string[]>> = {
  Paris: ['Concert at the Philharmonie, 15:00', 'Puppet show in the Jardin du Luxembourg, 16:00'],
}

function cityOf(input: unknown): string {
  if (typeof input === 'object' && input !== null && 'city' in input) {
    return typeof input.city === 'string' ? input.city : ''
  }
  return ''
}

export const findEvents: Tool = {
  name: 'find_events',
  description: 'List the published cultural events in a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
  effect: 'read',
  execute: (input) => [...(AGENDA[cityOf(input)] ?? [])],
}

/** Two scripted turns: the model asks for the tool, then answers from its result. */
const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'find_events', input: '{"city":"Paris"}' },
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls' },
        usage: { inputTokens: 40, outputTokens: 12 },
      },
    ],
    [
      {
        type: 'text-delta',
        delta: 'On Saturday in Paris: a concert at the Philharmonie at 15:00 ',
      },
      { type: 'text-delta', delta: 'and a puppet show in the Jardin du Luxembourg at 16:00.' },
      {
        type: 'finish',
        finishReason: { unified: 'stop' },
        usage: { inputTokens: 90, outputTokens: 25 },
      },
    ],
  ],
  { id: 'fake:guide' },
)

export const guide = defineAgent({
  name: 'guide',
  instructions: 'Answer only from the tools. If nothing relevant is found, say so.',
  model,
  tools: [findEvents],
  budget: { maxSteps: 4, maxOutputTokens: 800 },
  clock: fixedClock(Date.UTC(2026, 10, 28)),
  ids: sequentialIds('guide-'),
})

/** Runs the guide once and returns every event with the result folded from them. */
export async function askGuide(
  question: string,
): Promise<{ events: AgentEvent[]; result: RunResult<string> }> {
  const run = guide.run(question)
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return { events, result: await run.result }
}
