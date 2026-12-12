// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec'
import type { Budget } from '../domain/budget.ts'
import { inputParts, partsProblem } from '../domain/content.ts'
import type { ApprovalAnswer, ApprovalRequest, Approvals } from '../domain/decision.ts'
import { LugosConfigError } from '../domain/errors.ts'
import type { JsonSchema, JsonValue } from '../domain/json.ts'
import { isJsonObject, isJsonValue } from '../domain/json.ts'
import type { Message, RunInput } from '../domain/messages.ts'
import type { ResponseFormat, ToolChoice } from '../domain/model-call.ts'
import type { RunState, SerializedRunState } from '../domain/run-state.ts'
import { initialRunState, restoreRunState } from '../domain/run-state.ts'
import type { Clock, IdGen } from '../ports/clock.ts'
import type { ConversationStore } from '../ports/conversation-store.ts'
import type { Authorize, Middleware } from '../ports/middleware.ts'
import type { ModelPort } from '../ports/model.ts'
import type { SavePort } from '../ports/run-store.ts'
import type { Tool } from '../ports/tool.ts'
import { systemClock } from './clock.ts'
import { randomIds } from './ids.ts'
import type { OutputCheck } from './loop.ts'
import { runLoop } from './loop.ts'
import type { RunHandle } from './run-handle.ts'
import { createRunHandle } from './run-handle.ts'

/**
 * The schema of a structured answer: a Standard Schema that also gives its JSON Schema, or a
 * JSON Schema plus a Standard Schema validator.
 */
export type OutputSchema<Output = unknown> =
  | (StandardSchemaV1<unknown, Output> & StandardJSONSchemaV1<unknown, Output>)
  | { readonly schema: JsonSchema; readonly validate: StandardSchemaV1<unknown, Output> }

/**
 * What `defineAgent` needs. `clock` and `ids` default to the system time and random UUIDs;
 * `maxParallelTools` bounds the tool calls of one reply that run at the same time (default 4).
 * `middleware` hooks run in declaration order. With `output`, the final answer is JSON that the
 * schema validates, and it becomes the run's typed `output`. `toolChoice` applies to every model
 * request (default `'auto'`, or `'required'` with `endOn`). `endOn` names the end tool: its
 * returned value, once `afterTool` lets it through, ends the run as `output`, and the run is in
 * tool-only answer mode: no text event, and a reply without tool calls fails with
 * `tool_call_missing`. `streamText` cannot be `'live'` with `endOn`; without it, `'held'` emits a
 * reply's text as one `text.delta` once `afterModel` proceeds, and nothing otherwise.
 * `authorize` is asked before each tool call start that an approval allows, and holds the call
 * when it gives no decision within `authorizeTimeoutMs`, which it needs: no lease is renewed
 * meanwhile, so the limit is shorter than the lease. Without it, an approval allows the start.
 */
export type AgentConfig<Context = unknown, Output = unknown> = {
  readonly name: string
  readonly instructions?: string
  readonly model: ModelPort
  readonly tools?: readonly Tool<unknown, Context>[]
  readonly maxParallelTools?: number
  readonly middleware?: readonly Middleware<Context>[]
  readonly authorize?: Authorize<Context>
  readonly authorizeTimeoutMs?: number
  readonly budget: Budget
  readonly clock?: Clock
  readonly ids?: IdGen
  readonly output?: OutputSchema<Output>
  readonly toolChoice?: ToolChoice
  readonly endOn?: string
  readonly streamText?: 'live' | 'held'
}

/**
 * `resume` continues an interrupted run, with an answer in `approvals` for each of its requests.
 * `model` replaces the agent's model for this run only; it must have the same `id`.
 * `conversation` loads the last `last` exchanges (default 10) of conversation `id` before a new
 * run, and appends the run's exchange when it ends with `end`. A resume takes the store only: it
 * never loads, and appends under the id its state carries. `durable` makes the run durable: it
 * writes its record at each save point through the port; a checkpoint resumes only with it.
 */
export type RunOptions<Context = unknown> = {
  /** The caller's own value, passed to tools and hooks. */
  readonly context?: Context
  readonly signal?: AbortSignal
  readonly resume?: SerializedRunState
  readonly approvals?: Approvals
  readonly model?: ModelPort
  readonly conversation?: {
    readonly store: ConversationStore
    readonly id?: string
    readonly last?: number
  }
  readonly durable?: SavePort
}

/** An immutable agent definition. It holds no run state. */
export interface Agent<Context = unknown, Output = unknown> {
  readonly name: string
  /**
   * Takes an input, a text or the parts of the user message, or `undefined` with
   * `options.resume`. A faulty part throws `LugosConfigError` naming its index and rule.
   */
  run(input: RunInput | undefined, options?: RunOptions<Context>): RunHandle<Output>
}

/** How the runs of an agent check and type their output; a fresh one per run. */
type Answer<Output> = () => {
  readonly checkOutput?: OutputCheck
  readonly typed: (output: unknown) => Output | undefined
}

/**
 * Validates the configuration and returns an agent. It performs no I/O and starts nothing. The
 * output of a run is its final text, with `output` the value the schema validated, and with
 * `endOn` the value the end tool returned; when `endOn` may or may not be set, it is JSON.
 */
export function defineAgent<Context = unknown>(
  config: AgentConfig<Context> & { readonly endOn: string; readonly output?: undefined },
): Agent<Context, JsonValue>
export function defineAgent<Context = unknown>(
  config: AgentConfig<Context> & { readonly output?: undefined; readonly endOn?: undefined },
): Agent<Context, string>
export function defineAgent<Context = unknown, Output = unknown>(
  config: AgentConfig<Context, Output> & {
    readonly output: OutputSchema<Output>
    readonly endOn?: undefined
  },
): Agent<Context, Output>
export function defineAgent<Context = unknown>(
  config: AgentConfig<Context> & { readonly output?: undefined },
): Agent<Context, JsonValue>
export function defineAgent<Context, Output>(
  config: AgentConfig<Context, Output>,
): Agent<Context, string> | Agent<Context, JsonValue> | Agent<Context, Output> {
  const { output, endOn } = config
  if (endOn !== undefined && output !== undefined) {
    throw new LugosConfigError('endOn and output exclude each other: the end tool gives the output')
  }
  if (endOn !== undefined) {
    const typed = (value: unknown) => (isJsonValue(value) ? value : undefined)
    return build(config, { type: 'text' }, () => ({ typed }))
  }
  if (output === undefined) {
    const typed = (value: unknown) => (typeof value === 'string' ? value : undefined)
    return build(config, { type: 'text' }, () => ({ typed }))
  }
  const validate = '~standard' in output ? output : output.validate
  // A JSON round trip turns the converter's record into plain JSON data.
  const converted: unknown =
    '~standard' in output
      ? JSON.parse(
          JSON.stringify(output['~standard'].jsonSchema.output({ target: 'draft-2020-12' })),
        )
      : output.schema
  if (!isJsonObject(converted)) {
    throw new LugosConfigError('the JSON Schema of the output is not a JSON object')
  }
  const schema: JsonSchema = converted
  return build(config, { type: 'json', schema }, () => {
    let checked: StandardSchemaV1.SuccessResult<Output> | undefined
    return {
      checkOutput: async (value) => {
        const result = await validate['~standard'].validate(value)
        if (!result.issues) checked = result
        return result
      },
      typed: (value) => (checked && Object.is(checked.value, value) ? checked.value : undefined),
    }
  })
}

function build<Context, Output>(
  config: AgentConfig<Context, unknown>,
  format: ResponseFormat,
  answer: Answer<Output>,
): Agent<Context, Output> {
  const { name, instructions, model, budget, tools = [], middleware = [] } = config
  const { maxParallelTools = 4 } = config
  if (!Number.isInteger(maxParallelTools) || maxParallelTools < 1) {
    throw new LugosConfigError(
      `maxParallelTools must be a positive integer, not ${maxParallelTools}`,
    )
  }
  const { authorize, authorizeTimeoutMs: timeoutMs = 0 } = config
  // A longer timer fires at once.
  const limited = Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs < 2 ** 31
  if (authorize ? !limited : config.authorizeTimeoutMs !== undefined) {
    throw new LugosConfigError('authorize needs authorizeTimeoutMs, from 1 to 2147483647')
  }
  const { maxSteps, maxInputTokens = 0, maxOutputTokens = 0, mediaTokens = 0 } = budget
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new LugosConfigError(`maxSteps must be a positive integer, not ${maxSteps}`)
  }
  for (const [limit, tokens] of [
    ['maxInputTokens', maxInputTokens],
    ['maxOutputTokens', maxOutputTokens],
    ['mediaTokens', mediaTokens],
  ] as const) {
    if (!Number.isInteger(tokens) || tokens < 0) {
      throw new LugosConfigError(`${limit} must be a non-negative integer, not ${tokens}`)
    }
  }
  // A later tool would silently replace an earlier one of the same name.
  const twice = tools.find((tool, at) => tools.findIndex((each) => each.name === tool.name) < at)
  if (twice) throw new LugosConfigError(`two tools are named ${twice.name}`)
  const { endOn, toolChoice = endOn === undefined ? 'auto' : 'required' } = config
  // A run that must call a tool can only end through an end tool, which 'none' cannot call.
  if (toolChoice === (endOn === undefined ? 'required' : 'none')) {
    throw new LugosConfigError("toolChoice 'required' needs endOn, and 'none' excludes it")
  }
  if (typeof toolChoice === 'object' && toolChoice.name !== endOn) {
    throw new LugosConfigError(`toolChoice may name only the end tool, not ${toolChoice.name}`)
  }
  if (endOn !== undefined && !tools.some((tool) => tool.name === endOn)) {
    throw new LugosConfigError(`endOn names an unknown tool: ${endOn}`)
  }
  if (endOn !== undefined && config.streamText === 'live') {
    throw new LugosConfigError("streamText cannot be 'live' with endOn")
  }
  const streamText: RunState['streamText'] =
    endOn === undefined ? (config.streamText ?? 'live') : 'none'
  const clock = config.clock ?? systemClock
  const ids = config.ids ?? randomIds
  const hookNames = ['beforeModel', 'afterModel', 'beforeTool', 'afterTool'] as const
  const hooks = hookNames.filter((hook) => middleware.some((each) => each[hook] !== undefined))
  const prepares = middleware.some((each) => each.prepareModel !== undefined)
  const specs = tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }))

  return Object.freeze({
    name,
    run(input: RunInput | undefined, options?: RunOptions<Context>): RunHandle<Output> {
      const {
        resume,
        approvals = {},
        model: runModel = model,
        conversation,
        durable,
      } = options ?? {}
      if (runModel.id !== model.id) {
        throw new LugosConfigError(
          `a per-run model must have the id ${model.id}, not ${runModel.id}`,
        )
      }
      const setup = { budget, tools: specs, hooks, prepares, format, toolChoice, endOn, streamText }
      let state: RunState
      if (resume === undefined) {
        if (input === undefined)
          throw new LugosConfigError('run needs an input or a state to resume')
        const problem = typeof input === 'string' ? undefined : partsProblem(input, 'run input')
        if (problem !== undefined) throw new LugosConfigError(problem)
        const messages: Message[] = [{ role: 'user', content: inputParts(input) }]
        if (instructions !== undefined) messages.unshift({ role: 'system', content: instructions })
        if (conversation && !conversation.id)
          throw new LugosConfigError('a new run with a conversation needs a conversation.id')
        state = initialRunState(name, messages, setup)
        if (conversation?.id) state = { ...state, conversation: { id: conversation.id, input } }
      } else {
        if (input !== undefined || resume.version !== 1) {
          throw new LugosConfigError('a resumed run takes no input and a state of version 1')
        }
        const unfit = resume.approvals.find(
          (request) => !fits(request, approvals[request.requestId]),
        )
        if (unfit)
          throw new LugosConfigError(`no answer to approval request ${unfit.requestId} fits it`)
        const saved = resume.conversation?.id
        const id = conversation && (conversation.id ?? saved)
        if (saved !== undefined && id !== saved)
          throw new LugosConfigError(`resume conversation ${saved} with conversation: { store }`)
        if (resume.saved && !durable)
          throw new LugosConfigError(
            'a checkpoint resumes only with durable, whose journal it needs',
          )
        state = restoreRunState(name, resume, setup)
      }
      if (durable) state = { ...state, journal: durable.journal }
      const last = conversation?.last ?? 1
      if (!Number.isInteger(last) || last < 1) {
        throw new LugosConfigError(`conversation.last must be a positive integer, not ${last}`)
      }
      const { checkOutput, typed } = answer()
      const stop = new AbortController()
      const signal = options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
      const events = (async function* () {
        yield* runLoop({
          ...(checkOutput && { checkOutput }),
          ...(conversation && { conversation }),
          ...(durable && { durable }),
          model: runModel,
          tools,
          maxParallelTools,
          middleware,
          ...(authorize && { authorize: { ask: authorize, timeoutMs } }),
          context: options?.context,
          clock,
          ids,
          signal,
          state,
          start: {
            type: 'start',
            runId: resume?.runId ?? ids.next(),
            at: clock.now(),
            model: runModel.id,
            ...(resume && { approvals }),
            ...(resume?.saved && {
              recovering: { point: resume.saved.point, messageId: ids.next() },
            }),
          },
        })
      })()
      return createRunHandle(events, typed, () => stop.abort())
    },
  })
}

/**
 * Whether an answer fits its request: an elicitation is approved with `content` and no `input`,
 * or denied; any other request takes neither `content` nor `action`, and the retry of an unknown
 * outcome, which keeps its idempotency key, takes no `input`.
 */
function fits(request: ApprovalRequest, answer: ApprovalAnswer | undefined): boolean {
  const { elicitation, outcomeUnknown } = request
  if (answer?.answer === 'approved') {
    if (elicitation) return answer.input === undefined && answer.content !== undefined
    return answer.content === undefined && (!outcomeUnknown || answer.input === undefined)
  }
  return answer !== undefined && (elicitation !== undefined || answer.action === undefined)
}
