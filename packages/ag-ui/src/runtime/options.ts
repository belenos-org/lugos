// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The options of `aguiHandler` (ADR 0006, section 4), frozen at the end of M3 task T3a, with
// conversations, `release` and the request context of `interrupts` (ADR 0007, sections 3, 4, 6).
import type {
  Agent,
  AgentEvent,
  Approvals,
  ConversationStore,
  ModelPort,
  SerializedRunState,
} from '@lugos/core'
import type { AguiRunInput } from '../domain/input.ts'
import type { AguiActivity, AguiPendingRequest, RecordedInterrupts } from '../domain/mapping.ts'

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
 * `context` for tools and hooks, and a per-run `model`. `conversationId` names the conversation
 * a new run loads and extends in the handler's `conversations` store; it is the application's
 * own id, never derived from the client's `threadId`, and a resume never takes one.
 */
export type AguiStart<Context = unknown> = {
  readonly input?: string
  readonly context?: Context
  readonly model?: ModelPort
  readonly conversationId?: string
}

/**
 * A stored run to resume, with an answer for each of its requests. `release` gives up the claim
 * on the stored run: the handler calls it when `agent.run` throws, before answering 500, and
 * never otherwise.
 */
export type AguiResume<Context = unknown> = {
  readonly resume: SerializedRunState
  readonly approvals: Approvals
  readonly context?: Context
  readonly model?: ModelPort
  readonly release?: () => Awaitable<void>
}

/**
 * Requests still waiting for an answer: streamed as an interrupt outcome, and nothing runs.
 * `runId`, the lugos run id of the requests, goes into `RUN_STARTED`'s `metadata.lugos.runId`.
 */
export type AguiPending = {
  readonly pending: readonly AguiPendingRequest[]
  readonly runId?: string
}

/**
 * The options of `aguiHandler`.
 * - `start` decides whether and how a new run starts; a `Response` (for example 401 or 429) is
 *   sent as is and nothing runs.
 * - `resume` handles a body with `resume` entries; without it, such a body gets 400.
 * - `interrupts` records the requests of an interrupted run and returns their `expiresAt`;
 *   without it, or when it fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`. It
 *   receives the request context of the AG-UI run whose execution raised them.
 * - `activities` turns an event into an `ACTIVITY_SNAPSHOT`, or into nothing.
 * - `conversations` holds the conversations: a new run whose `start` gives a `conversationId`
 *   loads and extends it; a resume gets the store only and extends the conversation of the run
 *   it resumes.
 */
export type AguiHandlerOptions<Context = unknown> = {
  readonly agent: Agent<Context>
  readonly start: (ctx: AguiStartContext) => Awaitable<Response | AguiStart<Context>>
  readonly resume?: (
    ctx: AguiRequestContext,
  ) => Awaitable<Response | AguiResume<Context> | AguiPending>
  readonly interrupts?: (
    events: readonly InterruptEvent[],
    ctx: AguiRequestContext,
  ) => Awaitable<RecordedInterrupts>
  readonly activities?: (event: AgentEvent) => AguiActivity | undefined
  readonly conversations?: ConversationStore
}
