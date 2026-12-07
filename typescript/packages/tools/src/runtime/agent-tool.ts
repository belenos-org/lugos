// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// agentTool (ADR 0016, section 11): a child agent run inside a tool call, with ids derived from the
// call's idempotency key, its usage reported to the parent and its interrupts as a returned ask.
import type {
  Agent,
  AgentEvent,
  Effect,
  IdGen,
  JsonSchema,
  RunHandle,
  RunResult,
  Tool,
  ToolContext,
} from '@lugos/core'
import { isToolError } from '@lugos/core'
import { answersOf, readCarry, stopped } from '../domain/child-run.ts'
import type { ToolValidator } from '../domain/schema.ts'
import { isRecord } from '../domain/todos.ts'

/**
 * What `agentTool` needs. `effect` is required: the caller knows what the child's tools do.
 * `child` builds the child agent from the `IdGen` it is given, which it passes as `ids` so that
 * the child's run id, and its tools' idempotency keys, derive from the parent call's. `context`
 * maps the parent's tool context to the child's (default: the parent's context); `output` maps
 * the child's result to the tool's value (default: its output); `onEvent` receives every child
 * event, which the parent's stream never holds. An `onEvent` that throws aborts the child, whose
 * usage is still reported, and the call fails with the error.
 */
export type AgentToolOptions<Context = unknown, ChildContext = Context> = {
  readonly name: string
  readonly description: string
  readonly effect: Effect
  readonly output?: (result: RunResult) => unknown
  readonly onEvent?: (event: AgentEvent) => void
} & (
  | { readonly child: (ids: IdGen) => Agent<Context>; readonly context?: undefined }
  | {
      readonly child: (ids: IdGen) => Agent<ChildContext>
      readonly context: (ctx: ToolContext<Context>) => ChildContext
    }
)

const TASK_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    task: { type: 'string', description: 'The task, with everything the subagent needs to know.' },
  },
  required: ['task'],
  additionalProperties: false,
}

const validate: ToolValidator<{ readonly task: string }> = {
  '~standard': {
    version: 1,
    vendor: 'lugos',
    validate: (value) =>
      isRecord(value) && typeof value.task === 'string'
        ? { value: { task: value.task } }
        : { issues: [{ message: 'the input must be an object with a string task' }] },
  },
}

/**
 * Returns a tool that runs the child agent on the model's `task`, with the parent's signal. A
 * child that ends gives its output; one that stops otherwise or fails gives `tool_failed`; one
 * that is interrupted gives a returned ask whose `carry` holds its state, and the call runs again
 * on an approved resume. The usage of each child segment is reported to the parent's budget.
 */
export function agentTool<Context = unknown, ChildContext = Context>(
  options: AgentToolOptions<Context, ChildContext>,
): Tool<{ readonly task: string }, Context> {
  const { name, description, effect, output, onEvent } = options
  type Started = Parameters<Agent['run']>

  function start(ids: IdGen, ctx: ToolContext<Context>, ...[input, run]: Started): RunHandle {
    if (options.context === undefined) {
      return options.child(ids).run(input, { ...run, context: ctx.context })
    }
    return options.child(ids).run(input, { ...run, context: options.context(ctx) })
  }

  return {
    name,
    description,
    inputSchema: TASK_SCHEMA,
    validate,
    effect,
    async execute({ task }, ctx) {
      const carried = ctx.carry === undefined ? undefined : readCarry(ctx.carry)
      if (isToolError(carried)) return carried
      const round = carried?.round ?? 0
      let count = 0
      const ids: IdGen = { next: () => `${ctx.idempotencyKey}:${round}/${count++}` }
      const handle =
        carried === undefined
          ? start(ids, ctx, task, { signal: ctx.signal })
          : start(ids, ctx, undefined, {
              signal: ctx.signal,
              resume: carried.state,
              approvals: answersOf(carried.state, ctx.answer),
            })
      try {
        for await (const event of handle) onEvent?.(event)
      } finally {
        // An `onEvent` that throws stops the child; its usage is reported all the same.
        ctx.reportUsage?.((await handle.result).usage)
      }
      const result = await handle.result
      return stopped(name, result, round) ?? (output ? output(result) : result.output)
    },
  }
}
