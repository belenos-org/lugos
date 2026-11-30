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
export {};
// index.d.ts
export type { AguiMessage, AguiResumeEntry, AguiRunInput } from './domain/input.ts';
export type { AguiEventsOptions, RecordedInterrupts } from './domain/mapping.ts';
export { aguiEvents } from './domain/mapping.ts';
export { aguiHandler } from './runtime/handler.ts';
export type { AguiActivity, AguiHandlerOptions, AguiPending, AguiRequestContext, AguiResume, AguiStart, AguiStartContext, Awaitable, InterruptEvent, } from './runtime/options.ts';
// runtime/handler.d.ts
import type { AguiHandlerOptions } from './options.ts';
/**
 * Serves `agent` over AG-UI: takes a `Request` whose body is a `RunAgentInput`, returns a
 * `Response`. An invalid body gets 400, a `start` hook's `Response` is sent as is, a hook that
 * throws gets 500 with a generic body; otherwise the response streams the run's AG-UI events.
 */
export declare function aguiHandler<Context = unknown>(options: AguiHandlerOptions<Context>): (request: Request) => Promise<Response>;
// runtime/options.d.ts
import type { Agent, AgentEvent, ApprovalRequest, Approvals, ModelPort, SerializedRunState } from '@lugos/core';
import type { AguiRunInput } from '../domain/input.ts';
import type { RecordedInterrupts } from '../domain/mapping.ts';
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
 * `context` for tools and hooks, and a per-run `model`.
 */
export type AguiStart<Context = unknown> = {
    readonly input?: string;
    readonly context?: Context;
    readonly model?: ModelPort;
};
/** A stored run to resume, with an answer for each of its requests. */
export type AguiResume<Context = unknown> = {
    readonly resume: SerializedRunState;
    readonly approvals: Approvals;
    readonly context?: Context;
    readonly model?: ModelPort;
};
/** Requests still waiting for an answer: streamed as an interrupt outcome, nothing runs. */
export type AguiPending = {
    readonly pending: readonly {
        readonly request: ApprovalRequest;
        readonly expiresAt?: string;
    }[];
};
/** An `ACTIVITY_SNAPSHOT` to emit after an event's own AG-UI events. */
export type AguiActivity = {
    readonly messageId: string;
    readonly activityType: string;
    readonly content: {
        readonly [key: string]: unknown;
    };
    readonly replace?: boolean;
};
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
    readonly agent: Agent<Context>;
    readonly start: (ctx: AguiStartContext) => Awaitable<Response | AguiStart<Context>>;
    readonly resume?: (ctx: AguiRequestContext) => Awaitable<Response | AguiResume<Context> | AguiPending>;
    readonly interrupts?: (events: readonly InterruptEvent[]) => Awaitable<RecordedInterrupts>;
    readonly activities?: (event: AgentEvent) => AguiActivity | undefined;
};
