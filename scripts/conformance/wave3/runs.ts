// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The scripted runs of the wave-3 fixtures (ADR 0021, section 3), in a closed data vocabulary
// that a port's replay reads: the agent's name, instructions, budget, tool choice and output
// schema (whose answers are accepted as they are); the scripted model's id and turns; stub tools
// whose calls (by call id) return a value or an error result, some needing approval; middleware
// that decides on one tool by name; the clock and the id prefix; the input. No concurrency: each turn calls at most one tool, so the runs are exact.
import {
  type Agent,
  type AgentConfig,
  type Budget,
  type Decision,
  defineAgent,
  type HookName,
  type JsonSchema,
  type Middleware,
  type ModelPort,
  type ModelStreamPart,
  type Tool,
  type ToolChoice,
  toolError,
} from '@lugos/core'
import { fixedClock, sequentialIds } from '@lugos/testing'
import { scripted } from '../events.ts'
import type { RunTool } from '../wave2/agents.ts'

export { textReply, toolReply } from '../wave2/agents.ts'

/** A stub tool, which may need approval. */
export type StubTool = RunTool & { readonly needsApproval?: true }

/** A middleware that takes `decision` at `hook` for each call of `toolName`, else proceeds. */
export type StubDecision = {
  readonly hook: Extract<HookName, 'beforeTool'>
  readonly toolName: string
  readonly decision: Exclude<Decision, { readonly kind: 'proceed' }>
}

/** The agent of a wave-3 run, without its model's turns. */
export type AgentSetup = {
  readonly name: string
  readonly instructions?: string
  readonly budget: Budget
  readonly toolChoice?: ToolChoice
  /** The JSON Schema of a structured answer; any answer is accepted as it is. */
  readonly output?: { readonly schema: JsonSchema }
  /** The end tool: a run whose tool choice is `required` ends when it returns. */
  readonly endOn?: string
  readonly tools: readonly StubTool[]
  readonly decisions?: readonly StubDecision[]
  readonly clock: { readonly start: number; readonly step: number }
}

/** One run: the agent, its model and turns, its ids and its input. */
export type RunSetup = {
  readonly agent: AgentSetup
  readonly model: { readonly id: string; readonly turns: readonly (readonly ModelStreamPart[])[] }
  readonly ids: { readonly prefix: string }
  readonly input: string
}

/** The stub tools of `setup`, each returning the value or error result its call id names. */
export function toolsOf(tools: readonly StubTool[]): Tool[] {
  return tools.map(
    ({ calls, needsApproval, ...definition }): Tool => ({
      ...definition,
      ...(needsApproval && { needsApproval }),
      execute(_input, ctx) {
        const call = calls[ctx.callId]
        if (call === undefined) throw new Error(`no outcome for call ${ctx.callId}`)
        return 'value' in call ? call.value : toolError(call.error.code, call.error.message)
      },
    }),
  )
}

/** The middleware of `decisions`. */
const decide = (decisions: readonly StubDecision[]): Middleware[] =>
  decisions.map(({ toolName, decision }) => ({
    beforeTool: (_ctx, call) => (call.name === toolName ? decision : { kind: 'proceed' }),
  }))

/**
 * The agent of `agent` on `model` (the scripted port, or a wrapper of it), with `middleware`
 * after the stub decisions, and ids `<prefix>1`, …
 */
export function agentOf(
  agent: AgentSetup,
  model: ModelPort,
  prefix: string,
  middleware: readonly Middleware[] = [],
): Agent<unknown, unknown> {
  const { tools, decisions = [], clock, output, ...rest } = agent
  const config: AgentConfig & { readonly output?: undefined } = {
    ...rest,
    model,
    tools: toolsOf(tools),
    middleware: [...decide(decisions), ...middleware],
    clock: fixedClock(clock.start, clock.step),
    ids: sequentialIds(prefix),
  }
  if (output === undefined) return defineAgent(config)
  const { endOn, ...answered } = config
  if (endOn !== undefined) throw new Error('endOn and output exclude each other')
  const validate = {
    '~standard': {
      version: 1,
      vendor: 'lugos-conformance',
      validate: (value: unknown) => ({ value }),
    },
  } as const
  return defineAgent({ ...answered, output: { schema: output.schema, validate } })
}

/** The scripted port of `setup`. */
export const modelOf = (setup: RunSetup['model']): ModelPort => scripted(setup.id, setup.turns)

/** A JSON value's text with its keys as written: the reference's `JSON.stringify`. */
export const text = (value: unknown): string => JSON.stringify(value)
