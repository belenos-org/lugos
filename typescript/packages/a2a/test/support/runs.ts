// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The lugos side of the A2A tests: an agent whose scripted model calls the remote agent's tool,
// with a fixed clock and ids (typescript/AGENTS.md, Tests), and the resume of its interrupts as a
// restarted process would resume them, through JSON.
import type {
  Agent,
  JsonValue,
  ModelRequest,
  ModelStreamPart,
  RunResult,
  SerializedRunState,
  Tool,
  ToolResultPart,
} from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

/** A model reply that calls the tool `name` once with `{ message }`, as call `call-1`. */
export const callTurn = (name: string, message: JsonValue): readonly ModelStreamPart[] => [
  { type: 'tool-call', callId: 'call-1', name, input: JSON.stringify({ message }) },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

/** A model reply that ends the run with `text`. */
export const textTurn = (text: string): readonly ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** An agent over `tools` whose scripted model follows `script`, with a fixed clock and ids. */
export function scriptedAgent(
  tools: readonly Tool[],
  script: readonly (readonly ModelStreamPart[])[],
): { readonly agent: Agent; readonly model: FakeModel } {
  const model = fakeModel(script)
  const agent = defineAgent({
    name: 'assistant',
    model,
    tools,
    budget: { maxSteps: 6 },
    clock: fixedClock(0),
    ids: sequentialIds('a2a-'),
  })
  return { agent, model }
}

/** The tool results a model request carries. */
export function toolResultsIn(request: ModelRequest | undefined): readonly ToolResultPart[] {
  return (request?.messages ?? []).flatMap((message) =>
    message.role === 'tool' ? message.content : [],
  )
}

/** The state as a restarted process reads it back: through JSON text only. */
export function throughJson(state: SerializedRunState): SerializedRunState {
  const restored: SerializedRunState = JSON.parse(JSON.stringify(state))
  return restored
}

/** Resumes `state`, after a JSON round trip, approving every pending request with `content`. */
export function resumeApproved(
  agent: Agent,
  state: SerializedRunState,
  content: JsonValue,
): Promise<RunResult> {
  const restored = throughJson(state)
  const approvals = Object.fromEntries(
    restored.approvals.map(({ requestId }) => [
      requestId,
      { answer: 'approved' as const, content },
    ]),
  )
  return agent.run(undefined, { resume: restored, approvals }).result
}

/**
 * Runs `agent` on `input`, then resumes it approved with the next of `replies`, as
 * `{ reply }`, each time it interrupts. Returns the last result and the question of every ask.
 */
export async function untilDone(agent: Agent, input: string, replies: readonly string[]) {
  const asked: string[] = []
  let result = await agent.run(input).result
  while (result.stopReason === 'interrupted' && result.state !== undefined) {
    const reply = replies[asked.length]
    if (reply === undefined) throw new Error('the run asked more often than the test answers')
    asked.push(...result.state.approvals.map(({ elicitation }) => elicitation?.message ?? ''))
    result = await resumeApproved(agent, result.state, { reply })
  }
  return { result, asked }
}
