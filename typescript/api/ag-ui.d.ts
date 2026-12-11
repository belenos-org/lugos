// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/framing.d.ts
import type { AGUIEvent } from '@ag-ui/core';
/** One Server-Sent Events frame: `data: `, the event's JSON text, then a blank line. */
export declare function sseFrame(event: AGUIEvent): string;
// domain/input.d.ts
/** A client message: an object with a string `role`; the rest is untrusted and unchecked. */
export type AguiMessage = {
    readonly role: string;
    readonly [key: string]: unknown;
};
/** One answer to an interrupt, as the client sent it. */
export type AguiResumeEntry = {
    readonly interruptId: string;
    readonly status: 'resolved' | 'cancelled';
    readonly payload?: unknown;
    readonly [key: string]: unknown;
};
/**
 * A `RunAgentInput` body that passed the check: non-empty `threadId` and `runId`, `messages`
 * with a string `role` each, and well-formed `resume` entries. Other keys (`tools`, `context`,
 * `state`, `forwardedProps`, …) are kept unchecked; they never reach the model.
 */
export type AguiRunInput = {
    readonly threadId: string;
    readonly runId: string;
    readonly messages: readonly AguiMessage[];
    readonly resume?: readonly AguiResumeEntry[];
    readonly [key: string]: unknown;
};
/** The checked body, or `undefined` when `value` is not an acceptable `RunAgentInput`. */
export declare function readRunInput(value: unknown): AguiRunInput | undefined;
// domain/mapping.d.ts
import type { AGUIEvent } from '@ag-ui/core';
import type { AgentEvent, ApprovalRequest } from '@lugos/core';
/** The `expiresAt` the application recorded for each request, by `requestId`. */
export type RecordedInterrupts = {
    readonly [requestId: string]: {
        readonly expiresAt?: string;
    };
};
/**
 * The client's ids, which AG-UI events carry instead of the lugos run id, and the recorded
 * interrupts of an interrupted run.
 */
export type AguiEventsOptions = {
    readonly threadId: string;
    readonly runId: string;
    readonly interrupts?: RecordedInterrupts;
};
type UsageEvent = Extract<AgentEvent, {
    readonly type: 'usage';
}>;
/** An `ACTIVITY_SNAPSHOT` to emit after an event's own AG-UI events. */
export type AguiActivity = {
    readonly messageId: string;
    readonly activityType: string;
    readonly content: {
        readonly [key: string]: unknown;
    };
    readonly replace?: boolean;
};
/** A request still waiting for an answer, with its recorded expiry. */
export type AguiPendingRequest = {
    readonly request: ApprovalRequest;
    readonly expiresAt?: string;
};
/** What the fold remembers between events. Plain data. */
export type MappingState = {
    readonly threadId: string;
    readonly runId: string;
    /** The open step and the open text message, if any. */
    readonly step?: number;
    readonly message?: string;
    /** The text message of the current reply: a discarded reply's, or a tool call's parent. */
    readonly reply?: string;
    readonly usage: readonly UsageEvent[];
    readonly requests: readonly ApprovalRequest[];
    /** Set once a terminal event was mapped: nothing follows it. */
    readonly ended: boolean;
};
export type Mapped = {
    readonly state: MappingState;
    readonly events: readonly AGUIEvent[];
};
export declare function initialMapping(threadId: string, runId: string): MappingState;
/**
 * Maps one event. `recorded` gives the `expiresAt` of each request when an interrupted run
 * finishes. Before a terminal event, the open message and step are closed; after it, nothing.
 */
export declare function mapEvent(state: MappingState, event: AgentEvent, recorded?: RecordedInterrupts): Mapped;
/**
 * Maps a run's events to AG-UI events, with the client's `threadId` and `runId`. The lugos run
 * id travels only in `RUN_STARTED`'s `metadata.lugos.runId`. Run state, decision reasons and
 * feedback, instructions and error messages are never part of the result.
 */
export declare function aguiEvents(events: Iterable<AgentEvent>, options: AguiEventsOptions): AGUIEvent[];
/** The `ACTIVITY_SNAPSHOT` of an activity. */
export declare function activityEvent(activity: AguiActivity): AGUIEvent;
/**
 * A run that does not run: `RUN_STARTED`, then `RUN_FINISHED` with an interrupt outcome listing
 * the requests still pending, as AG-UI allows when a resume does not answer them all.
 */
export declare function pendingEvents(ids: {
    readonly threadId: string;
    readonly runId: string;
}, pending: readonly AguiPendingRequest[], lugosRunId?: string): AGUIEvent[];
export {};
// index.d.ts
export type { AguiMessage, AguiResumeEntry, AguiRunInput } from './domain/input.ts';
export type { AguiActivity, AguiEventsOptions, AguiPendingRequest, RecordedInterrupts, } from './domain/mapping.ts';
export { aguiEvents } from './domain/mapping.ts';
export { aguiHandler } from './runtime/handler.ts';
export type { AguiHandlerOptions, AguiPending, AguiRequestContext, AguiResume, AguiStart, AguiStartContext, AguiUnrecorded, Awaitable, InterruptEvent, } from './runtime/options.ts';
// runtime/handler.d.ts
import type { AguiHandlerOptions } from './options.ts';
/**
 * Serves `agent` over AG-UI: takes a `Request` whose body is a `RunAgentInput`, returns a
 * `Response`. A content type other than `application/json` gets 415, an invalid body gets 400, a
 * hook's `Response` is sent as is, a hook that throws gets 500 with a generic body; otherwise
 * the response streams the run's AG-UI events.
 * - A new run stops when the request's signal aborts or the reader cancels the body.
 * - A resumed run is detached: it runs to its end whatever the client does, since an approved
 *   tool must not be left half done once its run was claimed.
 * - Unrecorded interrupt events are recorded and streamed as the run that raised them ends.
 */
export declare function aguiHandler<Context = unknown>(options: AguiHandlerOptions<Context>): (request: Request) => Promise<Response>;
// runtime/options.d.ts
import type { Agent, AgentEvent, Approvals, ConversationStore, ModelPort, SavePort, SerializedRunState } from '@lugos/core';
import type { AguiRunInput } from '../domain/input.ts';
import type { AguiActivity, AguiPendingRequest, RecordedInterrupts } from '../domain/mapping.ts';
/** A value, or a promise of it. */
export type Awaitable<T> = T | Promise<T>;
/** An `interrupt` event of a run: an approval request and the state to resume from. */
export type InterruptEvent = Extract<AgentEvent, {
    readonly type: 'interrupt';
}>;
/** What `start` and `resume` see: the request and its checked body. */
export type AguiRequestContext = {
    readonly request: Request;
    readonly body: AguiRunInput;
};
/** What `start` sees; `resuming` is true when a `resume` hook calls it for a resume. */
export type AguiStartContext = AguiRequestContext & {
    readonly resuming: boolean;
};
/**
 * How to run: the run's input (required for a new run, ignored on a resume), the caller's
 * `context` for tools and hooks, and a per-run `model`. `conversationId` names the conversation
 * a new run loads and extends in the handler's `conversations` store; it is the application's
 * own id, never derived from the client's `threadId`, and a resume never takes one. `durable`
 * makes the new run durable; a resume runs with its own `durable`, never this one.
 */
export type AguiStart<Context = unknown> = {
    readonly input?: string;
    readonly context?: Context;
    readonly model?: ModelPort;
    readonly conversationId?: string;
    readonly durable?: SavePort;
};
/**
 * A stored run to resume, with an answer for each of its requests. `release` gives up the claim
 * on the stored run: the handler calls it when `agent.run` throws, before answering 500, and
 * once after the run's terminal event when no work can have happened: the run emitted
 * `run.error` right after `run.started`, with only `usage` events between them, and the resume
 * approves no tool call. It never calls it otherwise: a resume that approved a tool call keeps
 * its claim, durable or not, since the tool may have run before the first event. A
 * `release` that fails changes nothing the client sees. `durable` is the save port over the
 * claimed run, which a durable run needs to resume.
 */
export type AguiResume<Context = unknown> = {
    readonly resume: SerializedRunState;
    readonly approvals: Approvals;
    readonly context?: Context;
    readonly model?: ModelPort;
    readonly release?: () => Awaitable<void>;
    readonly durable?: SavePort;
};
/**
 * Requests still waiting for an answer: streamed as an interrupt outcome, and nothing runs.
 * `runId`, the lugos run id of the requests, goes into `RUN_STARTED`'s `metadata.lugos.runId`.
 */
export type AguiPending = {
    readonly pending: readonly AguiPendingRequest[];
    readonly runId?: string;
};
/**
 * The interrupt events of a durable run whose requests were never recorded: the handler records
 * them through `interrupts` with the request context, as after a run that interrupts, and streams
 * the interrupt outcome; nothing runs. `runId` is the lugos run id of the requests.
 */
export type AguiUnrecorded = {
    readonly unrecorded: readonly InterruptEvent[];
    readonly runId: string;
};
/**
 * The options of `aguiHandler`.
 * - `start` decides whether and how a new run starts; a `Response` (for example 401 or 429) is
 *   sent as is and nothing runs.
 * - `resume` handles a body with `resume` entries; without it, such a body gets 400. It gives
 *   the run to resume, the requests still pending, or the unrecorded interrupt events.
 * - `interrupts` records the requests of an interrupted run and returns their `expiresAt`;
 *   without it, or when it fails, the run ends with `RUN_ERROR` `interrupt_not_recorded`. It
 *   receives the request context of the AG-UI run whose execution raised them.
 * - `activities` turns an event into an `ACTIVITY_SNAPSHOT`, or into nothing.
 * - `conversations` holds the conversations: a new run whose `start` gives a `conversationId`
 *   loads and extends it; a resume gets the store only and extends the conversation of the run
 *   it resumes.
 */
export type AguiHandlerOptions<Context = unknown> = {
    readonly agent: Agent<Context>;
    readonly start: (ctx: AguiStartContext) => Awaitable<Response | AguiStart<Context>>;
    readonly resume?: (ctx: AguiRequestContext) => Awaitable<Response | AguiResume<Context> | AguiPending | AguiUnrecorded>;
    readonly interrupts?: (events: readonly InterruptEvent[], ctx: AguiRequestContext) => Awaitable<RecordedInterrupts>;
    readonly activities?: (event: AgentEvent) => AguiActivity | undefined;
    readonly conversations?: ConversationStore;
};
