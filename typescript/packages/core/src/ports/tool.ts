// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { CallApproval, Elicitation } from '../domain/decision.ts'
import type { JsonSchema, JsonValue } from '../domain/json.ts'
import type { Effect } from '../domain/tool-call.ts'
import type { Usage } from '../domain/usage.ts'

/** What a tool receives besides its input. `context` is the caller's own value. */
export type ToolContext<Context = unknown> = {
  readonly context: Context
  readonly signal: AbortSignal
  readonly step: number
  readonly callId: string
  /** `runId:step:index`, stable across an interrupt, a resume and a recovery: forward it to the service. */
  readonly idempotencyKey: string
  /** The user's answer: set only when a resumed, approved elicitation call runs. */
  readonly answer?: JsonValue
  /** The `carry` of the `toolElicitation` the call returned, when it runs again on resume. */
  readonly carry?: JsonValue
  /** The approval that allowed this start, for example to exchange its reference for a token. */
  readonly approval?: CallApproval
  /**
   * Reports usage the tool spent, such as a subagent's model calls; given to `execute` only. The
   * reports of one call are summed and charged when it settles; a report after that is ignored.
   * A missing count is zero; `estimated: true`, as a child run's usage may hold, marks the charge.
   */
  reportUsage?(usage: Partial<Usage>): void
}

/** Declared as a method so that, like `execute`, a typed tool fits `Tool<unknown, Context>`. */
export type ApprovalPredicate<Input, Context> = {
  check(input: Input, ctx: ToolContext<Context>): boolean | Promise<boolean>
}['check']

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
  /** True when executing it again with the same idempotency key has no further effect. */
  readonly idempotent?: boolean
  readonly needsApproval?: boolean | ApprovalPredicate<Input, Context>
  /** What to ask the user for the validated input; a call to such a tool always interrupts. */
  elicitation?(input: Input): Elicitation
  execute(input: Input, ctx: ToolContext<Context>): unknown
}
