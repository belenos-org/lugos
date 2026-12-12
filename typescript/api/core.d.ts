// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/budget.d.ts
import type { Usage } from './usage.ts';
/**
 * The limits of one run. Token limits are totals for the whole run, checked before each model
 * call against the counted usage. lugos computes no money: a cost cap is a `beforeModel` hook.
 * `mediaTokens` is what the input bound counts for each image or file part (default
 * `MEDIA_TOKENS`): an estimate, since an image can cost more and a long PDF much more.
 */
export type Budget = {
    readonly maxSteps: number;
    readonly maxInputTokens?: number;
    readonly maxOutputTokens?: number;
    readonly mediaTokens?: number;
};
/** The input tokens a media part counts for when the budget sets no `mediaTokens`. */
export declare const MEDIA_TOKENS = 2000;
/**
 * The output-token bound of a model call whose input bound is `inputBound`: the output tokens
 * left, `Infinity` without an output limit, and 0 when the input bound exceeds the input tokens
 * left. Below 1, the model call must not start.
 */
export declare function outputAllowance(budget: Budget, used: Usage, inputBound: number): number;
// domain/content.d.ts
import type { ContentPart, RunInput } from './messages.ts';
/** The parts of a user message for a run input: a text is one text part. */
export declare const inputParts: (input: RunInput) => readonly ContentPart[];
/**
 * The first problem of a run input's parts or of tool content, naming the part and its rule, or
 * `undefined`. Tool content is inline only: a URL there is one the provider would fetch for a tool.
 */
export declare function partsProblem(parts: unknown, where: 'run input' | 'tool content'): string | undefined;
// domain/decision.d.ts
import type { JsonSchema, JsonValue } from './json.ts';
import type { Effect, ToolCall } from './tool-call.ts';
/** A point where the caller decides: a middleware hook, or the agent's `authorize`. */
export type HookName = 'beforeModel' | 'afterModel' | 'beforeTool' | 'afterTool' | 'authorize';
/**
 * A party, as a reference that only its issuer resolves: a SPIFFE ID, an OAuth `sub`, an employee
 * number. Never a token: it is logged and audited in clear.
 */
export type PartyRef = {
    readonly kind: 'user' | 'agent' | 'service';
    readonly issuer?: string;
    readonly subject: string;
};
/** The agent that acts, and the user it acts for; given when a run starts. */
export type RunParties = {
    readonly agent: PartyRef;
    readonly user?: PartyRef;
};
/**
 * The reference of the grant, decision or transaction behind an approval; never the grant itself.
 * `validUntil` is in milliseconds. Whoever resumes the run checks it on its own clock (see
 * `lapsed`), and the agent on its clock just before the start.
 */
export type AuthorizationRef = {
    readonly type: string;
    readonly reference: string;
    readonly validUntil?: number;
};
/** The approval that allows a tool call to start, as `authorize` and the tool see it. */
export type CallApproval = {
    readonly requestId: string;
    readonly approver?: PartyRef;
    readonly authorization?: AuthorizationRef;
    /** The run's parties, when its save port has them. */
    readonly parties?: RunParties;
};
/** What a tool asks the user, with MCP's field names; lugos does not read `requestedSchema`. */
export type Elicitation = {
    readonly message: string;
    readonly requestedSchema: JsonSchema;
};
/**
 * A request for an outside answer. Resume answers it by `requestId`. A request about a tool call
 * carries the tool's `effect`; an `elicitation` asks the user a question instead of an approval.
 */
export type ApprovalRequest = {
    readonly requestId: string;
    readonly reason: string;
    readonly call?: ToolCall;
    readonly effect?: Effect;
    readonly elicitation?: Elicitation;
    /** A returned ask's opaque state, passed back as `ctx.carry`; server state, never for a client. */
    readonly carry?: JsonValue;
    /** Set when the call may have run: approving it runs it again with the same idempotency key. */
    readonly outcomeUnknown?: {
        readonly key: string;
    };
    /**
     * Set when a `write` or `external` tool returned this form while it ran, with no `carry`, which
     * says as much: the call had begun, so a start refused later gives `tool_outcome_unknown`, never
     * `denied`.
     */
    readonly began?: true;
    /**
     * How many times the approved call was held, because `authorize` gave no decision or because the
     * authorization lapsed before the start: the request is already answered, and waits for the next
     * resume, not for a human.
     */
    readonly held?: number;
};
/**
 * A human's answer to an approval request: approved, possibly with an edited `input` for the
 * tool call, or denied, possibly with a `reason` sent back to the model. An elicitation is
 * approved with its `content` and no `input`, or denied with MCP's `action`; other requests
 * take neither. `approver` says who answered. `lapsed` says that `authorization` is no longer
 * valid: nothing starts, and a new request asks again.
 */
export type ApprovalAnswer = {
    readonly approver?: PartyRef;
} & ({
    readonly answer: 'approved';
    readonly input?: JsonValue;
    readonly content?: JsonValue;
    readonly authorization?: AuthorizationRef;
    readonly lapsed?: true;
} | {
    readonly answer: 'denied';
    readonly reason?: string;
    readonly action?: 'decline' | 'cancel';
});
/** The answers to approval requests, by `requestId`, given when a run resumes. */
export type Approvals = {
    readonly [requestId: string]: ApprovalAnswer;
};
/**
 * What a hook returns. An `interrupt` asks for an outside answer; the runtime turns it into an
 * `ApprovalRequest` with an id of its own.
 */
export type Decision = {
    readonly kind: 'proceed';
} | {
    readonly kind: 'deny';
    readonly reason: string;
} | {
    readonly kind: 'guide';
    readonly feedback: string;
} | {
    readonly kind: 'interrupt';
    readonly reason: string;
};
// domain/errors.d.ts
/** The base of every error lugos throws. `code` is stable and safe to branch on. */
export declare class LugosError extends Error {
    readonly name: string;
    readonly code: string;
    constructor(code: string, message: string);
}
/** A configuration or programming mistake, thrown by `defineAgent` and by value objects. */
export declare class LugosConfigError extends LugosError {
    readonly name: string;
    constructor(message: string);
}
/** An error as carried by `run.error`: plain, JSON-safe data. */
export type SerializableError = {
    readonly name: string;
    readonly message: string;
    readonly code?: string;
};
/** Turns anything thrown by an adapter into a `SerializableError`. */
export declare function toSerializableError(error: unknown): SerializableError;
// domain/events.d.ts
import type { ApprovalRequest, Decision, HookName } from './decision.ts';
import type { SerializableError } from './errors.ts';
import type { SerializedRunState } from './run-state.ts';
import type { ToolCall, ToolResult } from './tool-call.ts';
import type { Usage } from './usage.ts';
/** Why a run finished. A failure ends with `run.error` instead. */
export type StopReason = 'end' | 'max_steps' | 'budget' | 'aborted' | 'interrupted' | 'denied';
/** The single source of truth of a run. Every variant is JSON-safe. */
export type AgentEvent = {
    readonly type: 'run.started';
    readonly runId: string;
    readonly agent: string;
    /** The id of the run's model; the core always sets it. */
    readonly model?: string;
} | {
    readonly type: 'step.started';
    readonly step: number;
} | {
    readonly type: 'text.delta';
    readonly messageId: string;
    readonly delta: string;
} | {
    readonly type: 'object.delta';
    readonly messageId: string;
    readonly partial: unknown;
} | {
    readonly type: 'tool.call';
    readonly call: ToolCall;
} | {
    readonly type: 'tool.result';
    readonly result: ToolResult;
} | {
    readonly type: 'decision';
    readonly hook: HookName;
    readonly decision: Decision;
    /** The approved request an `authorize` decision is about; it stays approved. */
    readonly requestId?: string;
} | {
    readonly type: 'interrupt';
    readonly request: ApprovalRequest;
    readonly state: SerializedRunState;
} | {
    readonly type: 'usage';
    readonly usage: Usage;
} | {
    readonly type: 'run.finished';
    readonly stopReason: StopReason;
    readonly output?: unknown;
} | {
    readonly type: 'run.error';
    readonly error: SerializableError;
};
// domain/filter.d.ts
/** Equality conditions on metadata keys: every key of the clause must hold. */
export type FilterClause = {
    readonly [key: string]: string | number | boolean | null;
};
/** A list of clauses that must all hold. */
export type Filter = readonly FilterClause[];
/**
 * The one filter predicate: each clause holds when, for each of its own keys, the metadata has
 * that own key with a strictly equal value. A missing key never matches, not even `null`.
 */
export declare function matchesFilter(metadata: {
    readonly [key: string]: unknown;
}, filter: Filter): boolean;
// domain/json.d.ts
/** A value that survives `JSON.stringify` and `JSON.parse` unchanged. */
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | {
    readonly [key: string]: JsonValue;
};
/** A JSON Schema document, kept as plain data. */
export type JsonSchema = {
    readonly [key: string]: JsonValue;
};
/** Narrows a value to JSON data: anything `JSON.parse` returns passes. */
export declare function isJsonValue(value: unknown): value is JsonValue;
/** Narrows a value to a JSON object, such as a parsed JSON Schema document. */
export declare function isJsonObject(value: unknown): value is {
    readonly [key: string]: JsonValue;
};
// domain/messages.d.ts
import type { JsonValue } from './json.ts';
import type { ToolCall, ToolResult } from './tool-call.ts';
export type TextPart = {
    readonly type: 'text';
    readonly text: string;
};
/**
 * An image, inline as padded base64 `data` or by an absolute `https:` `url` that the provider
 * fetches; lugos never fetches it. Untrusted content, like every user and tool part. A media part
 * has no `text`: reading it on a content part gives `undefined`, as code written for text-only
 * user messages expects.
 */
export type ImagePart = {
    readonly type: 'image';
    readonly mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    readonly text?: never;
} & ({
    readonly data: string;
} | {
    readonly url: string;
});
/** A PDF, inline or by URL as an image part is, with an optional `filename`. */
export type FilePart = {
    readonly type: 'file';
    readonly mediaType: 'application/pdf';
    readonly filename?: string;
    readonly text?: never;
} & ({
    readonly data: string;
} | {
    readonly url: string;
});
/** A part of a user message or of tool content: text, or a media part (an image or a file). */
export type ContentPart = TextPart | ImagePart | FilePart;
/** What a run starts from: a text, or the parts of its user message. */
export type RunInput = string | readonly ContentPart[];
export type ToolCallPart = {
    readonly type: 'tool-call';
} & ToolCall;
export type ToolResultPart = {
    readonly type: 'tool-result';
} & ToolResult;
/** State a model returned for its next model call, from the adapter `source`; never read here. */
export type ProviderDataPart = {
    readonly type: 'provider-data';
    readonly source: string;
    readonly data: JsonValue;
};
/** Trusted instructions. Untrusted content never goes here. */
export type SystemMessage = {
    readonly role: 'system';
    readonly content: string;
};
export type UserMessage = {
    readonly role: 'user';
    readonly content: readonly ContentPart[];
};
export type AssistantMessage = {
    readonly role: 'assistant';
    readonly content: readonly (ProviderDataPart | TextPart | ToolCallPart)[];
};
export type ToolMessage = {
    readonly role: 'tool';
    readonly content: readonly ToolResultPart[];
};
export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage;
// domain/model-call.d.ts
import type { JsonSchema } from './json.ts';
import type { Message, ProviderDataPart } from './messages.ts';
import type { ReportedUsage } from './usage.ts';
/** A tool as the model sees it. */
export type ToolSpec = {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonSchema;
};
export type ToolChoice = 'auto' | 'none' | 'required' | {
    readonly type: 'tool';
    readonly name: string;
};
export type ResponseFormat = {
    readonly type: 'text';
} | {
    readonly type: 'json';
    readonly schema: JsonSchema;
};
/** What one model call sends to a `ModelPort`. */
export type ModelRequest = {
    readonly messages: readonly Message[];
    readonly tools: readonly ToolSpec[];
    readonly toolChoice: ToolChoice;
    readonly responseFormat: ResponseFormat;
    readonly maxOutputTokens?: number;
    readonly temperature?: number;
    readonly seed?: number;
    readonly signal: AbortSignal;
};
/** The part of a model request that a `prepareModel` hook may rewrite. */
export type PreparedRequest = Pick<ModelRequest, 'messages' | 'tools'>;
export type FinishReason = {
    readonly unified: 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other';
    readonly raw?: string;
};
/** One part of a model stream. A completed stream ends with exactly one `finish` or `error`. */
export type ModelStreamPart = ProviderDataPart | {
    readonly type: 'text-delta';
    readonly delta: string;
} | {
    readonly type: 'tool-call';
    readonly callId: string;
    readonly name: string;
    readonly input: string;
} | {
    readonly type: 'finish';
    readonly finishReason: FinishReason;
    readonly usage?: ReportedUsage;
} | {
    readonly type: 'error';
    readonly error: unknown;
    readonly requestSent?: boolean;
};
/**
 * The input-token bound of a model call, counting bytes and media parts: the UTF-8 byte length of
 * `JSON.stringify(request)` without its signal, where each image or file part counts `mediaTokens`
 * (default `MEDIA_TOKENS`) instead of its base64 `data`; a URL part's own bytes still count. Text
 * stays bytes, conservative for byte-level tokenizers; a media part's count is an estimate.
 */
export declare function requestByteLength(request: Omit<ModelRequest, 'signal'> & {
    readonly signal?: AbortSignal;
}): number;
/** With `mediaTokens`, what each media part counts; the one-argument form fits `requests.map`. */
export declare function requestByteLength(request: Omit<ModelRequest, 'signal'> & {
    readonly signal?: AbortSignal;
}, options: {
    readonly mediaTokens?: number;
}): number;
/**
 * `requestByteLength(request)`, given the sum of the `messageLength` of its messages: they are
 * not serialized again, so the work does not grow with the transcript.
 */
export declare function requestBytes(request: Omit<ModelRequest, 'signal'> & {
    readonly signal?: AbortSignal;
}, messageBytes: number): number;
/** The UTF-8 byte length of `JSON.stringify(value)`. */
export declare function jsonByteLength(value: unknown): number;
/**
 * A message's share of the input bound: its JSON byte length with the `data` of each media part
 * left out, plus `mediaTokens` for each media part of a user message or of tool content.
 */
export declare function messageLength(message: Message, mediaTokens: number): number;
// domain/run-result.d.ts
import type { SerializableError } from './errors.ts';
import type { AgentEvent, StopReason } from './events.ts';
import type { SerializedRunState } from './run-state.ts';
import type { Usage } from './usage.ts';
/**
 * The outcome of a run, folded from its events. Exactly one of `stopReason` (from
 * `run.finished`) and `error` (from `run.error`) is set. `output` is the text of the final
 * answer, or the validated value of a structured one.
 */
export type RunResult<Output = unknown> = {
    readonly output?: Output;
    readonly usage: Usage;
    readonly stopReason?: StopReason;
    readonly error?: SerializableError;
    readonly state?: SerializedRunState;
};
/** Folds a run's events into its `RunResult`, so that the result never disagrees with the stream. */
export declare function resultFromEvents(events: Iterable<AgentEvent>): RunResult;
// domain/run-state.d.ts
import type { Budget } from './budget.ts';
import type { ApprovalAnswer, ApprovalRequest, HookName } from './decision.ts';
import type { JsonValue } from './json.ts';
import type { Message, ProviderDataPart, RunInput } from './messages.ts';
import type { FinishReason, ResponseFormat, ToolChoice, ToolSpec } from './model-call.ts';
import type { ToolCall, ToolResult } from './tool-call.ts';
import type { Command, JournalEntry } from './transition.ts';
import type { ReportedUsage, Usage } from './usage.ts';
/** One finished run of a conversation: its input, a text or parts, and its decided output. */
export type ConversationExchange = {
    readonly runId: string;
    readonly input: RunInput;
    readonly output: JsonValue;
};
/** The versioned, JSON-safe projection of an interrupted run, from which it resumes. */
export type SerializedRunState = {
    readonly version: 1;
    readonly runId: string;
    readonly agent: string;
    readonly messages: readonly Message[];
    readonly step: number;
    readonly usage: Usage;
    readonly pendingToolCalls: readonly ToolCall[];
    readonly toolResults: readonly ToolResult[];
    readonly approvals: readonly ApprovalRequest[];
    /** The end tool's value recorded before the interrupt, wrapped so that `null` is a value. */
    readonly endOutput?: {
        readonly value: JsonValue;
    };
    /** The conversation the run belongs to, and its input, appended when it ends. */
    readonly conversation?: {
        readonly id: string;
        readonly input: RunInput;
    };
    /** The save point a checkpoint was written at; an interrupt state has none (ADR 0008). */
    readonly saved?: {
        readonly point: CheckpointPoint;
    };
};
/** An approved request of a resumed run, and what it allows its tool call. */
export type Grant = {
    readonly request: ApprovalRequest;
    readonly answer: Extract<ApprovalAnswer, {
        readonly answer: 'approved';
    }>;
    /** Whether the journal held a begin of the call when the request was answered. */
    readonly begun: boolean;
};
/** The save points that write a checkpoint: a new run's first state, before a model call, a reply. */
export type CheckpointPoint = 'created' | 'model' | 'reply';
/** The model reply being streamed in the current step; `finishReason` comes with its `finish` part. */
export type Reply = {
    /** The id of the model call's parts, kept so that held text is emitted with it. */
    readonly messageId?: string;
    /** Provider data in arrival order, first in the assistant message (ADR 0012). */
    readonly providerData?: readonly ProviderDataPart[];
    readonly text: string;
    readonly toolCalls: readonly ToolCall[];
    readonly usage?: ReportedUsage;
    readonly finishReason?: FinishReason;
};
/** The state of the pure loop state machine. Plain data, so that a run can be serialized. */
export type RunState = {
    /** `deciding` waits for a model hook, or for the `beforeTool` decisions of a batch. */
    readonly status: 'ready' | 'deciding' | 'model' | 'tools' | 'finished';
    readonly runId: string;
    readonly agent: string;
    readonly startedAt: number;
    readonly messages: readonly Message[];
    /** The sum of the `messageLength` of `messages`, kept so that a step's work stays constant. */
    readonly messageBytes: number;
    readonly step: number;
    readonly usage: Usage;
    readonly reply: Reply;
    readonly budget: Budget;
    /** The usage charged for the current model call when the provider reports none. */
    readonly worstCase: Usage;
    readonly tools: readonly ToolSpec[];
    /** `json` when the agent declares an `output` schema. */
    readonly format: ResponseFormat;
    /** The hooks that at least one middleware implements. */
    readonly hooks: readonly HookName[];
    /** Whether a middleware implements `prepareModel`. */
    readonly prepares: boolean;
    /** The tool names the step's prepared request offered; every tool when absent. Not serialized. */
    readonly offered?: readonly string[];
    readonly toolChoice: ToolChoice;
    /** The end tool's name; with it, the run is in tool-only answer mode. */
    readonly endOn: string | undefined;
    /** `live` emits text as it arrives, `held` once `afterModel` proceeds, `none` never. */
    readonly streamText: 'live' | 'held' | 'none';
    /** The end tool's last kept value in the batch, with its batch index (reply order wins). */
    readonly endOutput?: {
        readonly value: JsonValue;
        readonly index: number;
    };
    /** The conversation the run belongs to, and its input, appended when it ends. */
    readonly conversation?: {
        readonly id: string;
        readonly input: RunInput;
    };
    /** The current batch, in call order; a result stays `null` until its tool call settles. */
    readonly batch: readonly ToolCall[];
    readonly results: readonly (ToolResult | null)[];
    /** How many leading results of the batch were emitted as `tool.result`. */
    readonly emitted: number;
    /** Batch indexes cleared by `beforeTool`, run once every decision of the batch is in. */
    readonly cleared: readonly number[];
    /** The approval requests the run waits for; it is interrupted once no tool call is open. */
    readonly requests: readonly ApprovalRequest[];
    /** The inputs approvers edited, by `callId`, for the current batch. */
    readonly edits: {
        readonly [callId: string]: JsonValue;
    };
    /** The approvals of the resume, by batch index. Not serialized: a held call keeps its request. */
    readonly granted: {
        readonly [index: number]: Grant;
    };
    /** The commands held until the save in flight is applied, in order. */
    readonly after: readonly Command[];
    /** The journal a durable run started with, by idempotency key. */
    readonly journal: readonly JournalEntry[];
};
export declare const emptyReply: Reply;
/** The state before `start`: the agent's name, the run's first messages, budget, tools. */
export declare function initialRunState(agent: string, messages: readonly Message[], setup: {
    readonly budget: Budget;
    readonly tools: readonly ToolSpec[];
    readonly hooks?: readonly HookName[];
    readonly prepares?: boolean;
    readonly format?: ResponseFormat;
    readonly toolChoice?: ToolChoice;
    readonly endOn?: string | undefined;
    readonly streamText?: 'live' | 'held' | 'none';
}): RunState;
type Setup = Parameters<typeof initialRunState>[2];
/** The state a run resumes from: its projection without the agent's setup; `saved` marks a checkpoint. */
export declare function serializeRunState(state: RunState, point?: CheckpointPoint): SerializedRunState;
/**
 * Restores a serialized state under the agent's setup. A pending batch is the tool calls of the
 * last assistant message; the results before the first unsettled one were already emitted.
 */
export declare function restoreRunState(agent: string, saved: SerializedRunState, setup: Setup): RunState;
export {};
// domain/tool-call.d.ts
import type { Elicitation } from './decision.ts';
import type { JsonValue } from './json.ts';
import type { ContentPart } from './messages.ts';
/** What a tool does to the world. */
export type Effect = 'read' | 'write' | 'external';
/** One request by the model to run a tool. `input` is the JSON text the model sent, unmodified. */
export type ToolCall = {
    readonly callId: string;
    readonly name: string;
    readonly input: string;
};
/**
 * The answer to one tool call: a value, an error, a denial or tool content. Always untrusted
 * content. For `error` and `denied`, `output` is a tool error `{ code, message }` sent back to the
 * model; for `content`, `output` is the JSON value and `content` the parts the tool returned.
 */
export type ToolResult = {
    readonly callId: string;
    readonly name: string;
    readonly kind: 'value' | 'error' | 'denied' | 'content';
    readonly output: JsonValue;
    /** The parts of tool content: set exactly when `kind` is `content`. */
    readonly content?: readonly ContentPart[];
};
/** The code of a tool error. */
export type ToolErrorCode = 'input_invalid' | 'output_invalid' | 'tool_timeout' | 'tool_failed' | 'unknown_tool' | 'tool_not_offered' | 'denied' | 'tool_outcome_unknown';
declare const brand: unique symbol;
/** A coded error, as a tool returns it; its private brand tells it apart from a value. */
export type ToolError = {
    readonly code: ToolErrorCode;
    readonly message: string;
    readonly [brand]: true;
};
/** What a tool returns to produce a coded error result `{ code, message }` without throwing. */
export declare function toolError(code: ToolErrorCode, message: string): ToolError;
/** True for a value `toolError` made; a plain `{ code, message }` object is not one. */
export declare function isToolError(value: unknown): value is ToolError;
declare const asks: unique symbol;
/** A question a tool returns from `execute`; its private brand tells it apart from a value. */
export type ToolElicitation = {
    readonly elicitation: Elicitation;
    /** Opaque state the tool gets back as `ctx.carry` when the resumed call runs again. */
    readonly carry?: JsonValue;
    readonly [asks]: true;
};
/** What a tool returns to ask the user; an approved resume runs the call again with the answer. */
export declare function toolElicitation(elicitation: Elicitation, carry?: JsonValue): ToolElicitation;
/** True for a value `toolElicitation` made; a plain object with the same keys is not one. */
export declare function isToolElicitation(value: unknown): value is ToolElicitation;
declare const attaches: unique symbol;
/** Tool content as a tool returns it: inline parts and a JSON value; its brand tells it apart. */
export type ToolContent = {
    readonly content: readonly ContentPart[];
    readonly output: JsonValue;
    readonly [attaches]: true;
};
/**
 * What a tool returns to give the model text, images or PDFs besides its JSON `output` (default
 * `null`). Its parts are inline only: a `url` part, a faulty part or tool content from the end tool
 * gives a `tool_failed` result.
 */
export declare function toolContent(content: readonly ContentPart[], output?: JsonValue): ToolContent;
/** True for a value `toolContent` made; a plain object with the same keys is not one. */
export declare function isToolContent(value: unknown): value is ToolContent;
export {};
// domain/transition.d.ts
import type { Approvals, CallApproval, Decision, Elicitation } from './decision.ts';
import type { SerializableError } from './errors.ts';
import type { AgentEvent, StopReason } from './events.ts';
import type { JsonValue } from './json.ts';
import type { AssistantMessage, ContentPart } from './messages.ts';
import type { ModelRequest, ModelStreamPart, PreparedRequest } from './model-call.ts';
import type { CheckpointPoint, ConversationExchange, RunState, SerializedRunState } from './run-state.ts';
import type { Effect, ToolCall, ToolErrorCode, ToolResult } from './tool-call.ts';
import type { Usage } from './usage.ts';
/**
 * A fact fed to `transition`: something that happened. Ids and times arrive here as values.
 * `aborted` means the run's signal fired outside a model call; `model-aborted`, during one.
 * A `start` with `approvals` resumes a restored state; a `decided` interrupt carries its id and,
 * for a `beforeTool` hook, the tool's effect.
 * `failed` means a model call, a hook or the output validator failed; `output-checked` gives the
 * validator's answer, valid when it has no issue, with the `parsed` JSON it was given. `loaded` and
 * `appended` are the conversation store's answers; a store that rejects gives `failed`.
 * `prepared` gives the request the `prepareModel` pipeline returned.
 */
export type LoopInput = {
    readonly type: 'start';
    readonly runId: string;
    readonly at: number;
    readonly aborted?: boolean;
    readonly approvals?: Approvals;
    /** The id of the run's model, for `run.started`. */
    readonly model: string;
    /** Continues from a checkpoint; `messageId` is for the kept reply's held text. */
    readonly recovering?: {
        readonly point: CheckpointPoint;
        readonly messageId: string;
    };
} | {
    readonly type: 'model-part';
    readonly messageId: string;
    readonly part: ModelStreamPart;
} | {
    readonly type: 'model-ended';
} | {
    readonly type: 'failed';
    readonly error: SerializableError;
    readonly requestSent?: boolean;
} | {
    readonly type: 'output-checked';
    readonly value: unknown;
    readonly parsed: JsonValue;
    readonly issues: readonly string[];
} | {
    readonly type: 'model-aborted';
} | {
    readonly type: 'aborted';
} | {
    readonly type: 'tool-settled';
    readonly index: number;
    readonly outcome: ToolOutcome;
    /** The journal entry saved before the call executed. */
    readonly begun?: JournalEntry;
    /** The question comes from the run of the tool: the call had begun. */
    readonly returned?: boolean;
    /** It threw before the tool ran: the tool is missing, or its validation threw. */
    readonly early?: boolean;
    /** The tool asks a form before it starts; see `hadBegun`. */
    readonly asksFirst?: boolean;
} | {
    readonly type: 'tool-checked';
    readonly call: RunnableToolCall;
} | {
    readonly type: 'decided';
    readonly consult: Consult;
    readonly decision: Decision;
    readonly requestId?: string;
    readonly effect?: Effect;
} | {
    readonly type: 'loaded';
    readonly exchanges: readonly ConversationExchange[];
} | {
    readonly type: 'prepared';
    readonly request: PreparedRequest;
} | {
    readonly type: 'appended';
    readonly output: unknown;
    readonly parsed: JsonValue;
} | {
    readonly type: 'saved';
} | {
    readonly type: 'lease-lost';
} | {
    readonly type: 'store-failed';
    readonly message: string;
};
/**
 * How the shell's run of one tool call ended: validation, then execution, with the sum of the
 * usage the tool reported, if any. `attached` is tool content, its parts already checked.
 */
export type ToolOutcome = ({
    readonly type: 'returned';
    readonly value: JsonValue;
} | {
    readonly type: 'attached';
    readonly value: JsonValue;
    readonly content: readonly ContentPart[];
} | {
    readonly type: 'threw';
    readonly error: SerializableError;
} | {
    readonly type: 'coded';
    readonly code: ToolErrorCode;
    readonly message: string;
} | {
    readonly type: 'invalid';
    readonly issues: readonly string[];
} | {
    readonly type: 'approval';
    readonly requestId: string;
    readonly effect: Effect;
    readonly elicitation?: Elicitation;
    readonly carry?: JsonValue;
} | {
    readonly type: 'unknown';
    readonly requestId: string;
    readonly effect: Effect;
    readonly idempotent: boolean;
}
/** `authorize` refused the approved call, or gave no decision before its authorization lapsed. */
 | {
    readonly type: 'refused';
    readonly reason: string;
} | {
    readonly type: 'held';
    readonly reason: string;
}) & {
    readonly usage?: Partial<Usage>;
};
/** A journal entry of a `write` or `external` tool call, by idempotency key. */
export type JournalEntry = {
    readonly key: string;
    /** The approval that allowed this attempt: the `requestId` of an approved unknown-outcome request. */
    readonly attempt?: string;
    /** Absent while the tool call's outcome is unknown. */
    readonly outcome?: Extract<ToolOutcome, {
        readonly type: 'returned' | 'attached' | 'coded' | 'threw';
    }>;
};
/** How a run ended: its stop reason, with its output as JSON data for `end`, or its error. */
export type RunEnd = {
    readonly stopReason: StopReason;
    readonly output?: JsonValue;
} | {
    readonly error: SerializableError;
};
/** What a save point writes (ADR 0008, section 2). */
export type Save = {
    readonly point: CheckpointPoint | 'interrupt';
    readonly state: SerializedRunState;
} | {
    readonly point: 'begin' | 'settle';
    readonly entry: JournalEntry;
} | {
    readonly point: 'end';
    readonly state: SerializedRunState;
    readonly end: RunEnd;
};
/**
 * A tool call the shell must validate and execute; `index` is its place in the batch. With an
 * `approval`, the shell asks `authorize` before the begin; without, the tool's `needsApproval` and
 * `elicitation`. `answer` is the content of an approved elicitation, passed to the tool as
 * `ctx.answer`, with its `carry`.
 */
export type RunnableToolCall = {
    readonly approval?: Omit<CallApproval, 'parties'>;
    readonly answer?: JsonValue;
    readonly carry?: JsonValue;
    readonly index: number;
    /** The idempotency key, `runId:step:index`, given to the tool as `ctx.idempotencyKey`. */
    readonly key: string;
    /** The approval of an unknown outcome that allows this attempt. */
    readonly attempt?: string;
    /** Set once its begin is saved: the shell executes it without asking again. */
    readonly begun?: JournalEntry;
    /** The call may have run: the shell answers `unknown` without validating or executing it. */
    readonly unknown?: boolean;
    readonly callId: string;
    readonly name: string;
    readonly input: unknown;
};
/**
 * A request from `transition` to the shell; `check-output` validates the parsed final answer, and
 * `prepare-model` runs the `prepareModel` pipeline on the planned request of step `step`.
 * `append-conversation` is the commit point: once started, only the store's answer decides.
 * A `save` is never abortable, and no command is issued after it until it is applied.
 */
export type Command = {
    readonly type: 'emit';
    readonly event: AgentEvent;
} | {
    readonly type: 'save';
    readonly save: Save;
} | {
    readonly type: 'call-model';
    readonly request: Omit<ModelRequest, 'signal'>;
} | {
    readonly type: 'prepare-model';
    readonly step: number;
    readonly request: PreparedRequest;
} | {
    readonly type: 'run-tools';
    readonly step: number;
    readonly calls: readonly RunnableToolCall[];
} | {
    readonly type: 'check-output';
    readonly value: JsonValue;
} | {
    readonly type: 'load-conversation';
    readonly id: string;
} | {
    readonly type: 'append-conversation';
    readonly id: string;
    readonly exchange: ConversationExchange;
    readonly output: unknown;
} | Consult;
/** A request to run one hook through the middleware chain; `step` is the step it belongs to. */
export type Consult = {
    readonly type: 'consult';
    readonly step: number;
} & ({
    readonly hook: 'beforeModel';
} | {
    readonly hook: 'afterModel';
    readonly reply: AssistantMessage;
} | {
    readonly hook: 'beforeTool';
    readonly index: number;
    readonly call: ToolCall;
} | {
    readonly hook: 'afterTool';
    readonly index: number;
    readonly call: ToolCall;
    readonly result: ToolResult;
    /** The end tool's returned value, kept only if `afterTool` proceeds. */
    readonly end?: {
        readonly value: JsonValue;
    };
});
export type Transition = {
    readonly state: RunState;
    readonly commands: readonly Command[];
};
/** The pure agent loop: every decision on run state and event order is taken here. */
export declare function transition(state: RunState, input: LoopInput): Transition;
type Settled = Pick<Extract<LoopInput, {
    readonly type: 'tool-settled';
}>, 'index' | 'outcome' | 'returned' | 'early' | 'asksFirst'>;
/** Whether the call may have run before this attempt, by the journal or by what its grant answers. */
export declare function mayHaveRun(state: RunState, { index, asksFirst }: Pick<Settled, 'index' | 'asksFirst'>): boolean;
export {};
// domain/usage.d.ts
/**
 * Tokens consumed by one model call or summed over a run. `estimated` is set when a count was not
 * reported, or was not a non-negative integer, and its worst case was charged instead; a sum is
 * estimated when any term is. The detail counts are subsets of the totals: cache reads and writes
 * of `inputTokens`, reasoning of `outputTokens`. A detail is absent when it is unknown, and is never
 * estimated; a sum over model calls of which only some report it is a lower bound.
 */
export type Usage = {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens?: number;
    readonly cacheWriteInputTokens?: number;
    readonly reasoningTokens?: number;
    readonly estimated?: boolean;
};
/** Usage as a provider reports it in a `finish` part: any count may be missing. */
export type ReportedUsage = Partial<Omit<Usage, 'estimated'>>;
/** The detail counts of `Usage`, in the order they are copied and summed. */
export declare const usageDetails: readonly ['cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens'];
export declare const zeroUsage: Usage;
/** Sums two usages; a detail count is summed when either side has it, the other counting 0. */
export declare function addUsage(a: Usage, b: Usage): Usage;
// index.d.ts
export type { Budget } from './domain/budget.ts';
export { MEDIA_TOKENS } from './domain/budget.ts';
export type { ApprovalAnswer, ApprovalRequest, Approvals, AuthorizationRef, CallApproval, Decision, Elicitation, HookName, PartyRef, RunParties, } from './domain/decision.ts';
export type { SerializableError } from './domain/errors.ts';
export { LugosConfigError, LugosError } from './domain/errors.ts';
export type { AgentEvent, StopReason } from './domain/events.ts';
export type { Filter, FilterClause } from './domain/filter.ts';
export { matchesFilter } from './domain/filter.ts';
export type { JsonSchema, JsonValue } from './domain/json.ts';
export type { AssistantMessage, ContentPart, FilePart, ImagePart, Message, ProviderDataPart, RunInput, SystemMessage, TextPart, ToolCallPart, ToolMessage, ToolResultPart, UserMessage, } from './domain/messages.ts';
export type { FinishReason, ModelRequest, ModelStreamPart, PreparedRequest, ResponseFormat, ToolChoice, ToolSpec, } from './domain/model-call.ts';
export { requestByteLength } from './domain/model-call.ts';
export type { RunResult } from './domain/run-result.ts';
export { resultFromEvents } from './domain/run-result.ts';
export type { CheckpointPoint, ConversationExchange, SerializedRunState, } from './domain/run-state.ts';
export type { Effect, ToolCall, ToolContent, ToolElicitation, ToolError, ToolErrorCode, ToolResult, } from './domain/tool-call.ts';
export { isToolContent, isToolElicitation, isToolError, toolContent, toolElicitation, toolError, } from './domain/tool-call.ts';
export type { JournalEntry, RunEnd, Save, ToolOutcome } from './domain/transition.ts';
export type { ReportedUsage, Usage } from './domain/usage.ts';
export { addUsage } from './domain/usage.ts';
export type { ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalUpdate, ApprovalWrite, RunClaim, StoredRun, } from './ports/approval-store.ts';
export type { Clock, IdGen } from './ports/clock.ts';
export type { ConversationStore } from './ports/conversation-store.ts';
export type { EmbeddingPort, EmbeddingRequest, EmbeddingResponse } from './ports/embedding.ts';
export type { Authorize, AuthorizeRequest, Middleware, PrepareContext, StepContext, } from './ports/middleware.ts';
export type { ModelPort } from './ports/model.ts';
export type { Lease, RunRecord, RunStore, RunWrite, SavePort } from './ports/run-store.ts';
export type { ApprovalPredicate, Tool, ToolContext } from './ports/tool.ts';
export type { TranscriptionPort, TranscriptionRequest, TranscriptionResponse, TranscriptionSegment, } from './ports/transcription.ts';
export type { VectorHit, VectorPort, VectorRecord } from './ports/vector.ts';
export type { Agent, AgentConfig, OutputSchema, RunOptions } from './runtime/agent.ts';
export { defineAgent } from './runtime/agent.ts';
export { randomIds } from './runtime/ids.ts';
export type { RunHandle } from './runtime/run-handle.ts';
// ports/approval-store.d.ts
import type { AuthorizationRef, Elicitation, PartyRef } from '../domain/decision.ts';
import type { JsonValue } from '../domain/json.ts';
import type { SerializedRunState } from '../domain/run-state.ts';
import type { Effect } from '../domain/tool-call.ts';
/** `pending` moves to exactly one terminal status, which never changes. */
export type ApprovalStatus = 'pending' | 'approved' | 'edited' | 'denied' | 'expired';
/**
 * One approval request and its answer: the audit trail. Times are milliseconds from `Clock`.
 * The tool call fields are absent for a middleware interrupt, which has no tool call.
 */
export type ApprovalRecord = {
    readonly requestId: string;
    readonly runId: string;
    readonly callId?: string;
    readonly toolName?: string;
    readonly input?: JsonValue;
    readonly effect?: Effect;
    readonly assignees: readonly string[];
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly status: ApprovalStatus;
    readonly answeredBy?: string;
    readonly answeredAt?: number;
    /** Who answered, as a reference, and the reference of the grant behind an approval. */
    readonly approver?: PartyRef;
    readonly authorization?: AuthorizationRef;
    /** The answer's reason; `requestReason` is the request's own. */
    readonly reason?: string;
    readonly requestReason?: string;
    readonly editedInput?: JsonValue;
    /** The question of an elicitation request, and its answer: MCP's `content` and `action`. */
    readonly elicitation?: Elicitation;
    readonly content?: JsonValue;
    readonly action?: 'accept' | 'decline' | 'cancel';
    /** The idempotency key of a tool call that may have run, whose retry this request decides. */
    readonly outcomeUnknown?: {
        readonly key: string;
    };
    /** Incremented by the store on each accepted answer. */
    readonly version: number;
};
/** The answer fields an `answer` writes. */
export type ApprovalUpdate = Pick<ApprovalRecord, 'status'> & Partial<Pick<ApprovalRecord, 'answeredBy' | 'answeredAt' | 'approver' | 'authorization' | 'reason' | 'editedInput' | 'content' | 'action'>>;
/** The latest state of a run, with its version and whether a resume claimed it. */
export type StoredRun = {
    readonly state: SerializedRunState;
    readonly version: number;
    readonly claimed: boolean;
};
/** The outcome of `put` or `answer`: `conflict` carries the record the store holds. */
export type ApprovalWrite = {
    readonly kind: 'ok' | 'conflict';
    readonly record: ApprovalRecord;
};
/** The outcome of `claimRun`: `conflict` carries the run the store holds. */
export type RunClaim = {
    readonly kind: 'ok' | 'conflict';
    readonly run: StoredRun;
} | {
    readonly kind: 'missing';
};
/**
 * Persists approval requests and the latest state of their runs, implemented by an adapter.
 * Conflicts are values, never exceptions.
 * - `saveRun` stores a new latest state with a new version, unclaimed.
 * - `claimRun` claims the run when `version` is current and unclaimed, else returns `conflict`.
 * - `put` returns `conflict` when the `requestId` exists, and never overwrites it.
 * - `answer` applies `update` and increments the version when `version` is current; an unknown
 *   `requestId` gives `missing`.
 * - `pendingFor` lists stored `pending` records, by `createdAt`, for one assignee or all.
 */
export interface ApprovalStore {
    saveRun(runId: string, state: SerializedRunState): Promise<void>;
    loadRun(runId: string): Promise<StoredRun | undefined>;
    claimRun(runId: string, version: number): Promise<RunClaim>;
    put(record: ApprovalRecord): Promise<ApprovalWrite>;
    get(requestId: string): Promise<ApprovalRecord | undefined>;
    answer(requestId: string, version: number, update: ApprovalUpdate): Promise<ApprovalWrite | {
        readonly kind: 'missing';
    }>;
    pendingFor(query: {
        readonly assignee?: string;
    }): Promise<readonly ApprovalRecord[]>;
    forRun(runId: string): Promise<readonly ApprovalRecord[]>;
}
// ports/clock.d.ts
/** The source of time. `now()` returns milliseconds since the Unix epoch. */
export interface Clock {
    now(): number;
}
/** The source of ids: runs, messages and approval requests. */
export interface IdGen {
    next(): string;
}
// ports/conversation-store.d.ts
import type { ConversationExchange } from '../domain/run-state.ts';
/**
 * Stores conversations as exchanges, so that a loaded history always starts with a user message.
 * `load` returns the last `last` exchanges in append order, `[]` for an unknown id; ids are
 * isolated from one another, and one `append` stores its exchange whole or not at all. An `append`
 * whose `exchange.runId` the conversation already holds stores nothing and resolves, so that an
 * append repeated after a crash keeps one exchange per run (ADR 0008, section 6).
 */
export interface ConversationStore {
    load(conversationId: string, query: {
        readonly last: number;
    }): Promise<readonly ConversationExchange[]>;
    append(conversationId: string, exchange: ConversationExchange): Promise<void>;
}
// ports/embedding.d.ts
export type EmbeddingRequest = {
    readonly values: readonly string[];
    readonly dimensions?: number;
    readonly signal: AbortSignal;
};
/** One embedding per value, in input order. */
export type EmbeddingResponse = {
    readonly embeddings: readonly (readonly number[])[];
    readonly usage?: {
        readonly inputTokens?: number;
    };
};
/** An embedding model, implemented by an adapter. */
export interface EmbeddingPort {
    readonly id: string;
    embed(request: EmbeddingRequest): Promise<EmbeddingResponse>;
}
// ports/middleware.d.ts
import type { CallApproval, Decision } from '../domain/decision.ts';
import type { AssistantMessage, Message } from '../domain/messages.ts';
import type { PreparedRequest } from '../domain/model-call.ts';
import type { Effect, ToolCall, ToolResult } from '../domain/tool-call.ts';
import type { Usage } from '../domain/usage.ts';
/**
 * What a hook sees of the current step. `usage` is the run's usage so far, the sum of its `usage`
 * events, so that a `beforeModel` hook can apply the caller's own quota or price policy.
 */
export type StepContext<Context = unknown> = {
    readonly runId: string;
    readonly step: number;
    readonly messages: readonly Message[];
    readonly usage: Usage;
    readonly context: Context;
};
/** What a `prepareModel` hook sees: the step about to start, and the run's signal. */
export type PrepareContext<Context = unknown> = StepContext<Context> & {
    readonly signal: AbortSignal;
};
/**
 * Hooks run in declaration order; the first non-`proceed` decision short-circuits the rest.
 * `prepareModel` makes no decision: each one rewrites the previous one's request, a view sent to
 * the model and never stored, whose system messages must be unchanged and whose tools must be the
 * agent's own (`request_invalid`).
 */
export interface Middleware<Context = unknown> {
    beforeModel?(ctx: StepContext<Context>): Decision | Promise<Decision>;
    afterModel?(ctx: StepContext<Context>, reply: AssistantMessage): Decision | Promise<Decision>;
    beforeTool?(ctx: StepContext<Context>, call: ToolCall): Decision | Promise<Decision>;
    afterTool?(ctx: StepContext<Context>, call: ToolCall, result: ToolResult): Decision | Promise<Decision>;
    prepareModel?(ctx: PrepareContext<Context>, request: PreparedRequest): PreparedRequest | Promise<PreparedRequest>;
}
/** The start of a tool call that an approval allows, with the input it would run with. */
export type AuthorizeRequest = {
    readonly runId: string;
    readonly callId: string;
    readonly name: string;
    readonly input: unknown;
    readonly effect: Effect;
    readonly idempotencyKey: string;
    readonly approval: CallApproval;
};
/**
 * Says whether an approved tool call may start now. `proceed` starts it; `deny` gives the model a
 * denial, or `tool_outcome_unknown` when the call may have run. Anything else, a throw and the end
 * of the time limit hold the call: the run stops with the same request, and its stored answer
 * serves the next resume. `signal` fires at the time limit or when the run is aborted. Typed as a
 * method, like the hooks, so that the shell takes an agent of any context.
 */
export type Authorize<Context = unknown> = {
    check(request: AuthorizeRequest, ctx: {
        readonly context: Context;
        readonly signal: AbortSignal;
    }): Extract<Decision, {
        readonly kind: 'proceed' | 'deny';
    }> | Promise<Extract<Decision, {
        readonly kind: 'proceed' | 'deny';
    }>>;
}['check'];
// ports/model.d.ts
import type { ModelRequest, ModelStreamPart } from '../domain/model-call.ts';
/**
 * A chat model, implemented by an adapter. `stream` always streams. When `request.signal` is
 * aborted, iteration rejects with `signal.reason`, unwrapped, and no further part follows.
 */
export interface ModelPort {
    /** `provider:model`: names the model in a per-run check and in the caller's own policies. */
    readonly id: string;
    stream(request: ModelRequest): AsyncIterable<ModelStreamPart>;
}
// ports/run-store.d.ts
import type { RunParties } from '../domain/decision.ts';
import type { SerializedRunState } from '../domain/run-state.ts';
import type { JournalEntry, RunEnd, Save } from '../domain/transition.ts';
/** The right to execute a run and write its record; it has expired once `expiresAt ≤ now`. */
export type Lease = {
    readonly owner: string;
    readonly version: number;
    readonly expiresAt: number;
};
/** What a run store holds for one run (ADR 0008, section 1). JSON-safe. */
export type RunRecord = {
    readonly runId: string;
    /** Set by `create` and never changed: beside the state, so that no rewrite of it loses them. */
    readonly parties?: RunParties;
    readonly state: SerializedRunState;
    readonly status: 'running' | 'interrupted' | 'ended';
    readonly end?: RunEnd;
    /** The fencing token: only `acquire` increments it. */
    readonly version: number;
    readonly lease?: Omit<Lease, 'version'>;
    readonly journal: readonly JournalEntry[];
};
/** One write to a run record under its lease. */
export type RunWrite = {
    readonly state?: SerializedRunState;
    readonly status?: RunRecord['status'];
    readonly end?: RunEnd;
    /** Replaces the journal entry with the same key, or adds it. */
    readonly entry?: JournalEntry;
    /** The renewed expiry, or `null` to release the lease. */
    readonly expiresAt: number | null;
};
/**
 * Keeps one record per run, implemented by an adapter. Conflicts and lost leases are values, and
 * the store never reads a clock.
 * - `create` stores a new record; when the run id exists it writes nothing and gives `conflict`.
 * - `acquire` succeeds only when `version` is current, the record is not `ended` and its lease is
 *   absent or expired at `now`: it increments `version`, sets the lease and the status `running`.
 * - `write` applies `update` only when the record is not `ended` and holds a lease with the given
 *   owner at the given version, else gives `lost`; it never changes `version`.
 * - Concurrent writes of distinct journal entries both persist; an `ended` record never changes.
 */
export interface RunStore {
    create(record: RunRecord): Promise<{
        readonly kind: 'ok' | 'conflict';
    }>;
    load(runId: string): Promise<RunRecord | undefined>;
    acquire(runId: string, version: number, lease: Omit<Lease, 'version'>, now: number): Promise<{
        readonly kind: 'ok' | 'conflict';
        readonly record: RunRecord;
    } | {
        readonly kind: 'missing';
    }>;
    write(runId: string, lease: Omit<Lease, 'expiresAt'>, update: RunWrite): Promise<{
        readonly kind: 'ok' | 'lost';
    }>;
}
/**
 * The port through which a durable run's shell executes its save points (ADR 0008, section 2). A
 * run has at most one save in flight. A misused port answers `lost`; it never throws.
 */
export interface SavePort {
    /** The journal the run starts with: empty for a new run, the record's for a resume. */
    readonly journal: readonly JournalEntry[];
    /** The run's parties, given to `authorize` and to the tools with each approval. */
    readonly parties?: RunParties;
    save(save: Save): Promise<{
        readonly kind: 'ok' | 'lost';
    }>;
}
// ports/tool.d.ts
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { CallApproval, Elicitation } from '../domain/decision.ts';
import type { JsonSchema, JsonValue } from '../domain/json.ts';
import type { Effect } from '../domain/tool-call.ts';
import type { Usage } from '../domain/usage.ts';
/** What a tool receives besides its input. `context` is the caller's own value. */
export type ToolContext<Context = unknown> = {
    readonly context: Context;
    readonly signal: AbortSignal;
    readonly step: number;
    readonly callId: string;
    /** `runId:step:index`, stable across an interrupt, a resume and a recovery: forward it to the service. */
    readonly idempotencyKey: string;
    /** The user's answer: set only when a resumed, approved elicitation call runs. */
    readonly answer?: JsonValue;
    /** The `carry` of the `toolElicitation` the call returned, when it runs again on resume. */
    readonly carry?: JsonValue;
    /** The approval that allowed this start, for example to exchange its reference for a token. */
    readonly approval?: CallApproval;
    /**
     * Reports usage the tool spent, such as a subagent's model calls; given to `execute` only. The
     * reports of one call are summed and charged when it settles; a report after that is ignored.
     * A missing count is zero; `estimated: true`, as a child run's usage may hold, marks the charge.
     */
    reportUsage?(usage: Partial<Usage>): void;
};
/** Declared as a method so that, like `execute`, a typed tool fits `Tool<unknown, Context>`. */
export type ApprovalPredicate<Input, Context> = {
    check(input: Input, ctx: ToolContext<Context>): boolean | Promise<boolean>;
}['check'];
/**
 * A tool the model may call. `inputSchema` is what the model sees; `validate`, when present,
 * checks the parsed input. `execute` may return a promise of a JSON-serializable value.
 */
export interface Tool<Input = unknown, Context = unknown> {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonSchema;
    readonly validate?: StandardSchemaV1<unknown, Input>;
    readonly effect: Effect;
    /** True when executing it again with the same idempotency key has no further effect. */
    readonly idempotent?: boolean;
    readonly needsApproval?: boolean | ApprovalPredicate<Input, Context>;
    /** What to ask the user for the validated input; a call to such a tool always interrupts. */
    elicitation?(input: Input): Elicitation;
    execute(input: Input, ctx: ToolContext<Context>): unknown;
}
// ports/transcription.d.ts
export type TranscriptionRequest = {
    readonly audio: Blob | Uint8Array;
    readonly mediaType: string;
    readonly language?: string;
    readonly signal: AbortSignal;
};
/** A timed piece of a transcript, in seconds. */
export type TranscriptionSegment = {
    readonly start: number;
    readonly end: number;
    readonly text: string;
};
export type TranscriptionResponse = {
    readonly text: string;
    readonly segments: readonly TranscriptionSegment[];
    readonly language?: string;
};
/** A speech-to-text model, implemented by an adapter. */
export interface TranscriptionPort {
    readonly id: string;
    transcribe(request: TranscriptionRequest): Promise<TranscriptionResponse>;
}
// ports/vector.d.ts
import type { Filter } from '../domain/filter.ts';
import type { JsonValue } from '../domain/json.ts';
/** One stored chunk of a document, with its embedding. */
export type VectorRecord = {
    readonly id: string;
    readonly documentId: string;
    readonly content: string;
    readonly metadata: {
        readonly [key: string]: JsonValue;
    };
    readonly vector: readonly number[];
};
/** One query result; `similarity` is higher-is-better. */
export type VectorHit = Omit<VectorRecord, 'vector'> & {
    readonly similarity: number;
};
/**
 * A vector store, implemented by an adapter. `replaceDocument` is atomic: the document's old
 * chunks disappear and the new ones appear together. `query` returns only hits whose metadata
 * satisfies every clause of `filter`, as `matchesFilter` defines it.
 */
export interface VectorPort {
    replaceDocument(document: {
        readonly documentId: string;
        readonly fingerprint: string;
        readonly chunks: readonly VectorRecord[];
    }): Promise<void>;
    fingerprint(documentId: string): Promise<string | undefined>;
    deleteDocument(documentId: string): Promise<void>;
    query(query: {
        readonly vector: readonly number[];
        readonly topK: number;
        readonly filter: Filter;
    }): Promise<readonly VectorHit[]>;
}
// runtime/agent.d.ts
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import type { Budget } from '../domain/budget.ts';
import type { Approvals } from '../domain/decision.ts';
import type { JsonSchema, JsonValue } from '../domain/json.ts';
import type { RunInput } from '../domain/messages.ts';
import type { ToolChoice } from '../domain/model-call.ts';
import type { SerializedRunState } from '../domain/run-state.ts';
import type { Clock, IdGen } from '../ports/clock.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { Authorize, Middleware } from '../ports/middleware.ts';
import type { ModelPort } from '../ports/model.ts';
import type { SavePort } from '../ports/run-store.ts';
import type { Tool } from '../ports/tool.ts';
import type { RunHandle } from './run-handle.ts';
/**
 * The schema of a structured answer: a Standard Schema that also gives its JSON Schema, or a
 * JSON Schema plus a Standard Schema validator.
 */
export type OutputSchema<Output = unknown> = (StandardSchemaV1<unknown, Output> & StandardJSONSchemaV1<unknown, Output>) | {
    readonly schema: JsonSchema;
    readonly validate: StandardSchemaV1<unknown, Output>;
};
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
    readonly name: string;
    readonly instructions?: string;
    readonly model: ModelPort;
    readonly tools?: readonly Tool<unknown, Context>[];
    readonly maxParallelTools?: number;
    readonly middleware?: readonly Middleware<Context>[];
    readonly authorize?: Authorize<Context>;
    readonly authorizeTimeoutMs?: number;
    readonly budget: Budget;
    readonly clock?: Clock;
    readonly ids?: IdGen;
    readonly output?: OutputSchema<Output>;
    readonly toolChoice?: ToolChoice;
    readonly endOn?: string;
    readonly streamText?: 'live' | 'held';
};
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
    readonly context?: Context;
    readonly signal?: AbortSignal;
    readonly resume?: SerializedRunState;
    readonly approvals?: Approvals;
    readonly model?: ModelPort;
    readonly conversation?: {
        readonly store: ConversationStore;
        readonly id?: string;
        readonly last?: number;
    };
    readonly durable?: SavePort;
};
/** An immutable agent definition. It holds no run state. */
export interface Agent<Context = unknown, Output = unknown> {
    readonly name: string;
    /**
     * Takes an input, a text or the parts of the user message, or `undefined` with
     * `options.resume`. A faulty part throws `LugosConfigError` naming its index and rule.
     */
    run(input: RunInput | undefined, options?: RunOptions<Context>): RunHandle<Output>;
}
/**
 * Validates the configuration and returns an agent. It performs no I/O and starts nothing. The
 * output of a run is its final text, with `output` the value the schema validated, and with
 * `endOn` the value the end tool returned; when `endOn` may or may not be set, it is JSON.
 */
export declare function defineAgent<Context = unknown>(config: AgentConfig<Context> & {
    readonly endOn: string;
    readonly output?: undefined;
}): Agent<Context, JsonValue>;
export declare function defineAgent<Context = unknown>(config: AgentConfig<Context> & {
    readonly output?: undefined;
    readonly endOn?: undefined;
}): Agent<Context, string>;
export declare function defineAgent<Context = unknown, Output = unknown>(config: AgentConfig<Context, Output> & {
    readonly output: OutputSchema<Output>;
    readonly endOn?: undefined;
}): Agent<Context, Output>;
export declare function defineAgent<Context = unknown>(config: AgentConfig<Context> & {
    readonly output?: undefined;
}): Agent<Context, JsonValue>;
// runtime/clock.d.ts
import type { Clock } from '../ports/clock.ts';
/** The default `Clock`: the system time. The only file of the core that reads it. */
export declare const systemClock: Clock;
// runtime/ids.d.ts
import type { IdGen } from '../ports/clock.ts';
/** The default `IdGen`: random UUIDs. The only file of the core that reads randomness. */
export declare const randomIds: IdGen;
// runtime/loop.d.ts
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { AgentEvent } from '../domain/events.ts';
import type { RunState } from '../domain/run-state.ts';
import type { LoopInput } from '../domain/transition.ts';
import type { Clock, IdGen } from '../ports/clock.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { Authorize, Middleware } from '../ports/middleware.ts';
import type { ModelPort } from '../ports/model.ts';
import type { SavePort } from '../ports/run-store.ts';
import type { Tool } from '../ports/tool.ts';
/** Validates a parsed structured answer. */
export type OutputCheck = (value: unknown) => Promise<StandardSchemaV1.Result<unknown>>;
export type LoopSetup = {
    readonly model: ModelPort;
    readonly tools: readonly Tool[];
    readonly maxParallelTools: number;
    readonly middleware: readonly Middleware[];
    readonly authorize?: {
        readonly ask: Authorize;
        readonly timeoutMs: number;
    };
    readonly context: unknown;
    readonly clock: Clock;
    readonly ids: IdGen;
    readonly checkOutput?: OutputCheck;
    readonly conversation?: {
        readonly store: ConversationStore;
        readonly last?: number;
    };
    readonly durable?: SavePort;
    readonly signal: AbortSignal;
    readonly state: RunState;
    readonly start: Extract<LoopInput, {
        type: 'start';
    }>;
};
/**
 * The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
 * until the state machine reaches a terminal event. It tells an abort from a failure by
 * `signal.aborted` alone, and does not run a command once the signal fired, nor once the run is
 * finished, but `emit` and the save in flight.
 */
export declare function runLoop(setup: LoopSetup): AsyncGenerator<AgentEvent>;
// runtime/run-handle.d.ts
import type { AgentEvent } from '../domain/events.ts';
import type { RunResult } from '../domain/run-result.ts';
/**
 * A single-consumer stream of a run's events, plus its result folded from the same events.
 * Nothing runs until the handle is iterated or `result` is read. When nobody iterates, `result`
 * drains the stream itself. A second iteration, or one after `result` claimed the stream, throws.
 */
export interface RunHandle<Output = unknown> extends AsyncIterable<AgentEvent> {
    readonly result: Promise<RunResult<Output>>;
}
/**
 * `typed` recognises the output of the folded events as the agent's `Output`; `stop` aborts the
 * run, for a consumer that stops iterating before `result` is read.
 */
export declare function createRunHandle<Output>(source: AsyncIterator<AgentEvent>, typed: (output: unknown) => Output | undefined, stop?: () => void): RunHandle<Output>;
