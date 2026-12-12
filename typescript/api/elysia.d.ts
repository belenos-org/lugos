// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/resume.d.ts
import type { AguiResumeEntry } from '@lugos/ag-ui';
import type { ApprovalAnswer, ApprovalRecord, ApprovalRequest, Elicitation } from '@lugos/core';
/**
 * The answer an entry gives to a request. For an elicitation, a `resolved` payload is MCP's
 * `ElicitResult` with no other key: `{ action: 'accept', content }` whose `content` the form
 * accepts, or `{ action: 'decline' | 'cancel' }`; `cancelled` is the action `cancel`. For any
 * other request, a `resolved` payload is `{ answer: 'approved', input? }` or
 * `{ answer: 'denied', reason? }` with no other key, and `cancelled` is denied with the reason
 * `cancelled`. Anything else gives `undefined`.
 */
export declare function answerOf(entry: AguiResumeEntry, elicitation?: Elicitation): ApprovalAnswer | undefined;
/** One answer to write: the request and what it answers. */
export type PlannedAnswer = {
    readonly record: ApprovalRecord;
    readonly answer: ApprovalAnswer;
};
/**
 * Checks the entries against the records read for them, in order: an unknown request gives 404;
 * a repeated request, requests of two runs, an invalid payload or an `input` on an
 * unknown-outcome request (a retry under the same idempotency key) give 400; an elicitation
 * answered by anyone but its assignees (its asker) gives 403; an answer that contradicts a
 * recorded one gives 409. Otherwise, the run to resume and the answers to write.
 */
export declare function planResume(entries: readonly AguiResumeEntry[], records: readonly (ApprovalRecord | undefined)[], actor: string): {
    readonly status: 400 | 403 | 404 | 409;
} | {
    readonly runId: string;
    readonly answers: readonly PlannedAnswer[];
};
/**
 * The request a pending record was recorded from, as an AG-UI interrupt lists it, with its kind:
 * an elicitation keeps its question, an unknown-outcome request its idempotency key.
 */
export declare function requestOf(record: ApprovalRecord): ApprovalRequest;
/**
 * Milliseconds since the Unix epoch in ISO 8601 UTC, as `toISOString` writes them for years 0 to
 * 9999. Computed by hand (days to civil date) so that this layer reads no ambient time.
 */
export declare function isoTime(ms: number): string;
// index.d.ts
export { lugos } from './runtime/plugin.ts';
export type { LugosApprovals, LugosOptions } from './runtime/router.ts';
// router.d.ts
export type { LugosApprovals, LugosOptions } from './runtime/router.ts';
export { aguiRouter } from './runtime/router.ts';
// runtime/plugin.d.ts
import { Elysia } from 'elysia';
import { type LugosOptions } from './router.ts';
/**
 * Returns an Elysia plugin serving each agent at `POST <prefix>/agents/<name>/runs` over AG-UI
 * (a new run, or a resume when the body has `resume` entries; 404 for an unknown name) and, with
 * `approvals`, the actor's queue at `GET <prefix>/approvals`. It keeps no state of its own and
 * makes no network call: the approval store is the caller's adapter. Throws `LugosConfigError`
 * for a missing approvals hook, an `onRefusal` that is not a function or two agents with the
 * same name.
 */
export declare function lugos<Context = unknown>(options: LugosOptions<Context>): Elysia<string>;
// runtime/router.d.ts
import { type AguiHandlerOptions, type Awaitable, type InterruptEvent } from '@lugos/ag-ui';
import { type Agent, type ApprovalAnswer, type ApprovalRecord, type AuthorizationRef, type ConversationStore, type PartyRef } from '@lugos/core';
import type { ApprovalDesk, RecordOptions } from '@lugos/hitl';
/**
 * Who acts, who may answer, and who is assigned, for how long: the application's policy.
 * - `actor` resolves the caller from the request, or returns a `Response` (for example 401)
 *   sent as is; it runs before any lookup. When a run interrupts, it also resolves the asker
 *   from the request whose execution raised the interrupts; if it returns a `Response` or
 *   throws, nothing is recorded and the run ends with `interrupt_not_recorded`.
 * - `canAnswer` sees the answer the actor would give, `{ answer: 'approved', input? }` (an
 *   `input` edits the tool call), `{ answer: 'approved', content }` (an elicitation accepted),
 *   or `{ answer: 'denied', reason?, action? }`, so the application decides whether this actor
 *   may approve, edit or deny this request. It consents only by returning (or resolving to)
 *   exactly `true`; any other value refuses with 403, and a throw gives 500. An elicitation
 *   answered by anyone but its asker gets 403 before `canAnswer` is asked.
 * - `identify`, optional, is asked after `canAnswer` and before anything is written: it gives the
 *   references stored with the answer, who approves (`approver`) and the grant behind an approval
 *   (`authorization`). Both come from the application, never from the request body.
 * - `assign` gives the assignees and time to live of an interrupted run's requests, from the
 *   interrupt events, the request that raised them and its actor. An elicitation is assigned to
 *   that actor alone, whatever `assign` returns.
 * - `onRefusal`, optional, is awaited before each resume the plugin refuses before the desk: a
 *   record of another agent's run (404), a refusal of the resume plan (400, 403, 404, 409) or
 *   by `canAnswer` (403). It receives the `status`, the `actor`, the `runId` when the records
 *   read name one run, and the `requestIds` of the answers. If it throws or rejects, the answer
 *   is 500 and the desk is not called. Refusals the desk writes, the `Response`s of `actor` and
 *   `start` and a throwing `canAnswer` are not reported.
 */
export type LugosApprovals = {
    readonly desk: ApprovalDesk;
    readonly actor: (request: Request) => Awaitable<string | Response>;
    readonly canAnswer: (actor: string, record: ApprovalRecord, answer: ApprovalAnswer) => Awaitable<unknown>;
    readonly identify?: (actor: string, record: ApprovalRecord, answer: ApprovalAnswer) => Awaitable<{
        readonly approver?: PartyRef;
        readonly authorization?: AuthorizationRef;
    }>;
    readonly assign: (interrupts: readonly InterruptEvent[], context: {
        readonly request: Request;
        readonly actor: string;
    }) => Awaitable<RecordOptions>;
    readonly onRefusal?: (refusal: {
        readonly status: 400 | 403 | 404 | 409;
        readonly actor: string;
        readonly runId?: string;
        readonly requestIds: readonly string[];
    }) => Awaitable<void>;
};
/**
 * The options of the plugin and of the router: the agents served by name, each with a distinct
 * `defineAgent` name, the `start` hook of `aguiHandler`, the optional approvals, the optional
 * `activities` function, the optional conversation store passed to every handler and an optional
 * route prefix.
 */
export type LugosOptions<Context = unknown> = {
    readonly agents: {
        readonly [name: string]: Agent<Context>;
    };
    readonly start: AguiHandlerOptions<Context>['start'];
    readonly approvals?: LugosApprovals;
    readonly activities?: AguiHandlerOptions<Context>['activities'];
    readonly conversations?: ConversationStore;
    readonly prefix?: string;
};
/** The routes both servers share: a run of the agent served as `name`, and the approval queue. */
export type Routes = {
    readonly run: (name: string | undefined, request: Request) => Awaitable<Response>;
    readonly queue?: (request: Request) => Promise<Response>;
};
/**
 * Builds the routes of `options`. Throws `LugosConfigError` for a missing approvals hook, an
 * `onRefusal` that is not a function or two agents with the same name.
 */
export declare function routesOf<Context>(options: LugosOptions<Context>): Routes;
/**
 * Serves the Elysia plugin's routes from any server that takes a fetch handler, without Elysia:
 * `POST <prefix>/agents/<name>/runs` (a new run, or a resume when the body has `resume` entries;
 * 404 `Unknown agent.` for an unknown name) and, with `approvals`, the actor's queue at
 * `GET <prefix>/approvals`. Any other path or method gets 404 `Not found.`. Paths match exactly,
 * `prefix` is literal text, and `name` is percent-decoded once but for an encoded slash. It keeps
 * no state of its own and makes no network call. Throws `LugosConfigError` for a missing approvals hook, an `onRefusal` that is not a function
 * or two agents with the same name.
 */
export declare function aguiRouter<Context = unknown>(options: LugosOptions<Context>): (request: Request) => Promise<Response>;
