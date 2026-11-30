// SPDX-License-Identifier: CECILL-C
// The options of `aguiHandler` (ADR 0006, section 4), frozen at the end of M3 task T3a.
import type {
  Agent,
  AgentEvent,
  ApprovalRequest,
  Approvals,
  ModelPort,
  SerializedRunState,
} from '@lugos/core'
import type { AguiRunInput } from '../domain/input.ts'
import type { RecordedInterrupts } from '../domain/mapping.ts'

/** A value, or a promise of it. */
export type Awaitable<T> = T | Promise<T>

/** An `interrupt` event of a run: an approval request and the state to resume from. */
export type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

/** What `start` and `resume` see: the request and its checked body. */
export type AguiRequestContext = {
  readonly request: Request
  readonly body: AguiRunInput
}

/** What `start` sees; `resuming` is true when a `resume` hook calls it for a resume. */
export type AguiStartContext = AguiRequestContext & { readonly resuming: boolean }

/**
 * How to run: the run's input (required for a new run, ignored on a resume), the caller's
 * `context` for tools and hooks, and a per-run `model`.
 */
export type AguiStart<Context = unknown> = {
  readonly input?: string
  readonly context?: Context
  readonly model?: ModelPort
}

/** A stored run to resume, with an answer for each of its requests. */
export type AguiResume<Context = unknown> = {
  readonly resume: SerializedRunState
  readonly approvals: Approvals
  readonly context?: Context
  readonly model?: ModelPort
}

/** Requests still waiting for an answer: streamed as an interrupt outcome, nothing runs. */
export type AguiPending = {
  readonly pending: readonly {
    readonly request: ApprovalRequest
    readonly expiresAt?: string
  }[]
}

/** An `ACTIVITY_SNAPSHOT` to emit after an event's own AG-UI events. */
export type AguiActivity = {
  readonly messageId: string
  readonly activityType: string
  readonly content: { readonly [key: string]: unknown }
  readonly replace?: boolean
}

/**
 * The options of `aguiHandler`.
 * - `start` decides whether and how a new run starts; a `Response` (for example 401 or 429) is
 *   sent as is and nothing runs.
 * - `resume` handles a body with `resume` entries; without it, such a body gets 400.
 * - `interrupts` records the requests of an interrupted run and returns their `expiresAt`;
 *   without it, or when it fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`.
 * - `activities` turns an event into an `ACTIVITY_SNAPSHOT`, or into nothing.
 */
export type AguiHandlerOptions<Context = unknown> = {
  readonly agent: Agent<Context>
  readonly start: (ctx: AguiStartContext) => Awaitable<Response | AguiStart<Context>>
  readonly resume?: (
    ctx: AguiRequestContext,
  ) => Awaitable<Response | AguiResume<Context> | AguiPending>
  readonly interrupts?: (events: readonly InterruptEvent[]) => Awaitable<RecordedInterrupts>
  readonly activities?: (event: AgentEvent) => AguiActivity | undefined
}
