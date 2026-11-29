// SPDX-License-Identifier: CECILL-C
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { JsonSchema } from '../domain/json.ts'

/** What a tool does to the world. */
export type Effect = 'read' | 'write' | 'external'

/** What a tool receives besides its input. `context` is the caller's own value. */
export type ToolContext<Context = unknown> = {
  readonly context: Context
  readonly signal: AbortSignal
  readonly step: number
  readonly callId: string
}

/**
 * A tool the model may call. `inputSchema` is what the model sees; `validate`, when present,
 * checks the parsed input. `execute` may return a promise of a JSON-serializable value.
 */
export interface Tool<Input = unknown, Context = unknown> {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonSchema
  readonly validate?: StandardSchemaV1<unknown, Input>
  readonly effect: Effect
  readonly needsApproval?:
    | boolean
    | ((input: Input, ctx: ToolContext<Context>) => boolean | Promise<boolean>)
  execute(input: Input, ctx: ToolContext<Context>): unknown
}
