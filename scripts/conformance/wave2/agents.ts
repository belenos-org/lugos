// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The runs of the evals and otel fixtures, in a subset of the data vocabulary of
// `events.schema.json` (ADR 0018, section 4): the agent's name and budget, the scripted model
// turns, stub tools whose calls return a value or an error result, the clock, the id prefix and the
// input. No concurrency: each turn calls at most one tool, so the runs are exact.
import {
  type AgentConfig,
  type Budget,
  defineAgent,
  type Effect,
  type JsonValue,
  type ModelStreamPart,
  type Tool,
  type ToolErrorCode,
  toolError,
} from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { scripted } from '../events.ts'

/** A stub tool: each call id gives a value or an error result. */
export type RunTool = {
  readonly name: string
  readonly description: string
  readonly inputSchema: { readonly [key: string]: JsonValue }
  readonly effect: Effect
  readonly calls: {
    readonly [callId: string]:
      | { readonly value: JsonValue }
      | { readonly error: { readonly code: ToolErrorCode; readonly message: string } }
  }
}

/** One run: the data an implementation's data-driven runner reads. */
export type RunSetup = {
  readonly agent: { readonly name: string; readonly instructions?: string; readonly budget: Budget }
  readonly model: { readonly id: string; readonly turns: readonly (readonly ModelStreamPart[])[] }
  readonly tools: readonly RunTool[]
  readonly clock: { readonly start: number; readonly step: number }
  readonly ids: { readonly prefix: string }
  readonly input: string
}

/** The agent of `setup`; `run(setup)` gives its run's handle. */
export function agentOf(setup: RunSetup) {
  const tools = setup.tools.map(
    ({ calls, ...definition }): Tool => ({
      ...definition,
      execute(_input, ctx) {
        const call = calls[ctx.callId]
        if (call === undefined) throw new Error(`no outcome for call ${ctx.callId}`)
        return 'value' in call ? call.value : toolError(call.error.code, call.error.message)
      },
    }),
  )
  const config: AgentConfig & { readonly output?: undefined } = {
    ...setup.agent,
    model: scripted(setup.model.id, setup.model.turns),
    tools,
    clock: fixedClock(setup.clock.start, setup.clock.step),
    ids: sequentialIds(setup.ids.prefix),
  }
  return defineAgent(config)
}

/** A text reply, then `finish` with usage. */
export function textReply(text: string, inputTokens = 10, outputTokens = 5): ModelStreamPart[] {
  return [
    { type: 'text-delta', delta: text },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens, outputTokens } },
  ]
}

/** A reply that calls one tool, then `finish` with usage. */
export function toolReply(
  callId: string,
  name: string,
  input: JsonValue,
  inputTokens = 10,
  outputTokens = 5,
): ModelStreamPart[] {
  return [
    { type: 'tool-call', callId, name, input: JSON.stringify(input) },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls' },
      usage: { inputTokens, outputTokens },
    },
  ]
}
