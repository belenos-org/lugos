// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// defineTool (ADR 0004, section 2): a core `Tool` from a schema, with output validation, a
// timeout and a result size cap. Expected outcomes are coded tool errors, never exceptions.
import type { Effect, Tool, ToolContext } from '@lugos/core'
import { LugosConfigError, toolError } from '@lugos/core'
import type { ToolInputSchema, ToolValidator } from '../domain/schema.ts'
import { readInputSchema } from '../domain/schema.ts'
import { minimumResultBytes, truncate, utf8Length } from '../domain/truncation.ts'

/**
 * What `defineTool` needs. `input` types the value `execute` receives once validated; `output`,
 * when set, validates what `execute` returns. `timeoutMs` bounds a tool call with the signal
 * `timeoutSignal` returns (default `AbortSignal.timeout`); `maxResultBytes` caps the UTF-8 size
 * of the result's JSON text.
 */
export type ToolDefinition<Input = unknown, Context = unknown> = {
  readonly name: string
  readonly description: string
  readonly input: ToolInputSchema<Input>
  readonly output?: ToolValidator
  readonly effect: Effect
  readonly needsApproval?: Tool<Input, Context>['needsApproval']
  readonly timeoutMs?: number
  readonly timeoutSignal?: (ms: number) => AbortSignal
  readonly maxResultBytes?: number
  execute(input: Input, ctx: ToolContext<Context>): unknown
}

const systemTimeout = (ms: number): AbortSignal => AbortSignal.timeout(ms)

/**
 * Returns a core `Tool` whose `inputSchema` is the input schema's draft 2020-12 input form. A
 * value the output schema refuses becomes `output_invalid`, a timeout `tool_timeout`, and a
 * result over `maxResultBytes` a `TruncatedResult`. Throws `LugosConfigError` for a schema
 * without a JSON Schema, a `timeoutMs` that is not a positive number or a `maxResultBytes`
 * that is not an integer of at least 64.
 */
export function defineTool<Input, Context = unknown>(
  definition: ToolDefinition<Input, Context>,
): Tool<Input, Context> {
  const { name, description, effect, needsApproval, output, timeoutMs, maxResultBytes } = definition
  const { schema, validate } = readInputSchema(definition.input, name)
  if (timeoutMs !== undefined && !(timeoutMs > 0 && Number.isFinite(timeoutMs))) {
    throw new LugosConfigError(`timeoutMs of ${name} must be a positive number, not ${timeoutMs}`)
  }
  if (
    maxResultBytes !== undefined &&
    !(Number.isInteger(maxResultBytes) && maxResultBytes >= minimumResultBytes)
  ) {
    throw new LugosConfigError(
      `maxResultBytes of ${name} must be an integer of at least ${minimumResultBytes}, not ${maxResultBytes}`,
    )
  }
  const timeoutSignal = definition.timeoutSignal ?? systemTimeout

  async function bounded(input: Input, ctx: ToolContext<Context>): Promise<unknown> {
    if (timeoutMs === undefined) return definition.execute(input, ctx)
    const timer = timeoutSignal(timeoutMs)
    const timedOut = () => toolError('tool_timeout', `${name} timed out after ${timeoutMs} ms`)
    let stop = () => {}
    const expiry = new Promise<'expired'>((resolve) => {
      const listener = () => resolve('expired')
      if (timer.aborted) resolve('expired')
      timer.addEventListener('abort', listener)
      stop = () => timer.removeEventListener('abort', listener)
    })
    const signal = AbortSignal.any([ctx.signal, timer])
    const work = (async () => definition.execute(input, { ...ctx, signal }))()
    try {
      const settled = await Promise.race([work.then((value) => ({ value })), expiry])
      return settled === 'expired' ? timedOut() : settled.value
    } catch (error) {
      if (timer.aborted && !ctx.signal.aborted) return timedOut()
      throw error
    } finally {
      stop()
    }
  }

  const tool: Tool<Input, Context> = {
    name,
    description,
    inputSchema: schema,
    validate,
    effect,
    ...(needsApproval === undefined ? {} : { needsApproval }),
    async execute(input, ctx) {
      let value = await bounded(input, ctx)
      if (isCodedError(value)) return value
      if (output) {
        const checked = await output['~standard'].validate(value)
        if (checked.issues) {
          const reasons = checked.issues.map((issue) => issue.message).join('; ')
          return toolError('output_invalid', `${name} returned an invalid value: ${reasons}`)
        }
        value = checked.value
      }
      if (maxResultBytes === undefined) return value
      const json: string | undefined = JSON.stringify(value)
      return json !== undefined && utf8Length(json) > maxResultBytes
        ? truncate(json, maxResultBytes)
        : value
    },
  }
  return tool
}

/**
 * A value `toolError` made. Its brand is private to the core, but it is a symbol key, which no
 * JSON value has: such a value with a string `code` and `message` passes through unchanged.
 */
function isCodedError(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'message' in value &&
    typeof value.message === 'string' &&
    Object.getOwnPropertySymbols(value).length > 0
  )
}
