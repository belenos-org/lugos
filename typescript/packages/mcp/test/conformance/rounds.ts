// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Input-required rounds (ADR 0010, section 4), on both sides: what a server answers when it
// needs input, and a run whose every interrupt is kept as JSON and resumed approved, as a
// restarted process would resume it.
import type {
  Agent,
  JsonValue,
  ModelStreamPart,
  RunResult,
  SerializedRunState,
  Tool,
} from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import type {
  ElicitRequestFormParams,
  InputRequests,
  InputRequiredResult,
} from '@modelcontextprotocol/server'
import type { Recorded } from './in-process-server.ts'

/** A one-question form: MCP's boolean primitive. */
export const YES_NO: ElicitRequestFormParams['requestedSchema'] = {
  type: 'object',
  properties: { ok: { type: 'boolean', title: 'Go on?' } },
  required: ['ok'],
}

/** A form-mode `elicitation/create` input request asking `YES_NO`. */
export const formRequest = (message: string) => ({
  method: 'elicitation/create' as const,
  params: { mode: 'form' as const, message, requestedSchema: YES_NO },
})

/** An `input_required` result; `requestState` only when given. */
export function inputRequired(
  inputRequests: InputRequests | undefined,
  requestState?: string,
): InputRequiredResult {
  return {
    resultType: 'input_required',
    ...(inputRequests !== undefined && { inputRequests }),
    ...(requestState !== undefined && { requestState }),
  }
}

/**
 * A hand-written wire fixture (ADR 0010, section 6): the raw `input_required` answer to a
 * `tools/call` that the SDK server refuses to send, such as an input request the client did not
 * declare or a form MCP does not allow.
 */
export const wireInputRequired =
  (result: Readonly<Record<string, unknown>>) =>
  ({ rpc }: Recorded): Response | undefined =>
    rpc.method === 'tools/call'
      ? Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { resultType: 'input_required', ...result },
        })
      : undefined

/** An agent over `tools` whose scripted model follows `script`, with a fixed clock and ids. */
export function roundsAgent(
  tools: readonly Tool[],
  script: readonly (readonly ModelStreamPart[])[],
): { readonly agent: Agent; readonly model: FakeModel } {
  const model = fakeModel(script)
  const agent = defineAgent({
    name: 'assistant',
    model,
    tools,
    budget: { maxSteps: 4 },
    clock: fixedClock(0),
    ids: sequentialIds('mr-'),
  })
  return { agent, model }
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
 * Runs `agent` on `input`, then resumes it approved with `content` each time it interrupts.
 * Returns the last result and the message of every elicitation asked, in order.
 */
export async function untilDone(agent: Agent, input: string, content: JsonValue) {
  const asked: string[] = []
  let result = await agent.run(input).result
  while (result.stopReason === 'interrupted' && result.state !== undefined) {
    if (asked.length > 20) throw new Error('the run keeps interrupting')
    asked.push(...result.state.approvals.map(({ elicitation }) => elicitation?.message ?? ''))
    result = await resumeApproved(agent, result.state, content)
  }
  return { result, asked }
}
