// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// index.d.ts
export type { ProviderErrorCode, ProviderErrorOptions } from './mapping/errors.ts';
export { ProviderError } from './mapping/errors.ts';
export type { JsonObject, MaxTokensField } from './mapping/request.ts';
export type { BodyOption, CredentialOptions, ModelOptions, Resolvable, } from './transport/credentials.ts';
export type { Fetch } from './transport/http.ts';
export type { HttpProvider, HttpProviderConfig, MessagesOptions, ResponsesOptions, } from './transport/provider.ts';
export { httpProvider } from './transport/provider.ts';
// mapping/embedding.d.ts
import type { EmbeddingRequest, EmbeddingResponse } from '@lugos/core';
import { ProviderError } from './errors.ts';
import type { JsonObject } from './request.ts';
/** The embeddings body for `modelId`: the values in order, as floats; `dimensions` when set. */
export declare function embeddingBody(modelId: string, request: Pick<EmbeddingRequest, 'values' | 'dimensions'>): JsonObject;
/**
 * The embeddings of a 2xx response body, placed by their `index` (by list order when it is
 * missing), with `prompt_tokens` as `inputTokens`. A ProviderError unless there is exactly one
 * vector of numbers for each of the `count` values.
 */
export declare function embeddingResponseOf(status: number, value: unknown, count: number): EmbeddingResponse | ProviderError;
// mapping/errors.d.ts
import { LugosError } from '@lugos/core';
/** Whether a failure with this status is worth retrying. Status 0 means no HTTP response. */
export declare function isRetryableStatus(status: number): boolean;
/**
 * `credentials_unavailable` when the caller's credentials could not be resolved;
 * `mapping_unsupported` when the wire format cannot carry a part of the request (ADR 0025,
 * section 4); the four codes a wire format signals (ADR 0015, section 5); `provider_error` for
 * any other failure.
 */
export type ProviderErrorCode = 'provider_error' | 'credentials_unavailable' | 'mapping_unsupported' | 'context_overflow' | 'rate_limited' | 'quota_exceeded' | 'overloaded';
export type ProviderErrorOptions = {
    /** Default `provider_error`. */
    readonly code?: ProviderErrorCode;
    readonly status: number;
    readonly message: string;
    readonly providerCode?: string;
    readonly cause?: unknown;
    /** Overrides the value derived from the code and the status. */
    readonly retryable?: boolean;
};
/**
 * A failed exchange with the provider: carried by a stream's `error` part, thrown by `embed` and
 * `transcribe`. `code` is `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded`
 * when the wire format signals it, `credentials_unavailable` when the caller's credentials could
 * not be resolved and `mapping_unsupported` when the wire format cannot carry a part of the
 * request (no request was sent in either case), else `provider_error`. `status` is the HTTP
 * status, or 0 when no response arrived. `providerCode` is the provider's own error code or type,
 * when it sent one. `retryable` tells whether a later attempt may succeed: true for
 * `rate_limited` and `overloaded`, false for the other signalled codes, for credentials and for a
 * mapping, else by status; a response with `x-should-retry: false` is never retryable.
 */
export declare class ProviderError extends LugosError {
    readonly name: string;
    readonly code: ProviderErrorCode;
    readonly status: number;
    readonly providerCode?: string;
    readonly retryable: boolean;
    constructor(options: ProviderErrorOptions);
}
export declare const isRecord: (value: unknown) => value is Record<string, unknown>;
/**
 * The code an envelope signals, in this order: a quota or spend limit, a context overflow, a rate
 * limit (or status 429), an overload (or status 529). Its `code`, `type` and `details.error_code`
 * are read apart (ADR 0015, section 5).
 */
export declare function codeOf(status: number, envelope: Record<string, unknown>): ProviderErrorCode;
/**
 * Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
 * code }`, coded by `codeOf`. The provider code is its string `code`, else its `type`. Returns
 * undefined otherwise.
 */
export declare function errorFromEnvelope(status: number, value: unknown): ProviderError | undefined;
/**
 * The ProviderError for a non-2xx response with this body text; a body with no envelope is coded
 * by its status alone. `retryable` overrides the derived value (`x-should-retry: false`).
 */
export declare function errorFromResponse(status: number, body: string, retryable?: boolean): ProviderError;
// mapping/messages-request.d.ts
import type { ModelRequest } from '@lugos/core';
import { type JsonObject } from './request.ts';
/** The API version this mapping speaks, sent as `anthropic-version`. */
export declare const MESSAGES_VERSION = "2026-10-21";
/** The fields a Messages model call sets or depends on: the caller's `body` may not set them. */
export declare const MESSAGES_RESERVED: ReadonlySet<string>;
/**
 * The streamed body for `modelId`, sending back the provider data of `source` only. `max_tokens`
 * is `maxTokens`, or the request's `maxOutputTokens` when smaller.
 */
export declare function messagesBody(modelId: string, request: ModelRequest, source: string, maxTokens: number): JsonObject;
// mapping/messages-stream.d.ts
import type { JsonValue, ModelStreamPart, ReportedUsage } from '@lugos/core';
type Block = {
    readonly kind: 'tool';
    readonly id: string;
    readonly name: string;
    readonly json: string;
} | {
    readonly kind: 'thinking';
    readonly item: Readonly<Record<string, JsonValue>>;
};
export type MessagesState = {
    /** The `source` of the provider data this stream yields: `messages/<name>`. */
    readonly source: string;
    /** The open tool and thinking blocks, by index. */
    readonly blocks: Readonly<Record<number, Block>>;
    /** Whether text came out, and how many tool calls: where a thinking block stands. */
    readonly text: boolean;
    readonly calls: number;
    readonly usage?: ReportedUsage;
    readonly stopReason?: string;
    /** Whether `message_stop` arrived: what follows it is not read. */
    readonly done: boolean;
};
export type MessagesStep = {
    readonly state: MessagesState;
    readonly parts: readonly ModelStreamPart[];
};
/** The state before a stream's first event, for provider data from `source`. */
export declare const messagesState: (source: string) => MessagesState;
/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export declare function readMessagesEvent(state: MessagesState, data: string, status: number): MessagesStep;
/** Whether `message_stop` arrived. */
export declare const messagesFinished: (state: MessagesState) => boolean;
/**
 * The part that closes the stream: `finish`, with the stop reason mapped and kept as `raw`, and
 * the usage reported. Without `message_stop` the finish reason is `interrupted`.
 */
export declare function endOfMessages(state: MessagesState): readonly ModelStreamPart[];
export {};
// mapping/placement.d.ts
import type { AssistantMessage } from '@lugos/core';
/**
 * `base` (the text item, if any, then the tool calls) with the items of `source`'s provider data
 * put back where they stood. `rebuild` returns the item to send, or undefined to skip one whose
 * shape is not this format's. Stable: items placed at the same point keep their order.
 */
export declare function withProviderData<T>(message: AssistantMessage, source: string, base: {
    readonly text: readonly T[];
    readonly calls: readonly T[];
}, rebuild: (item: Readonly<Record<string, unknown>>) => T | undefined): T[];
// mapping/request.d.ts
import type { FilePart, ImagePart, JsonValue, ModelRequest, ToolResult } from '@lugos/core';
export type JsonObject = {
    readonly [key: string]: JsonValue;
};
/** A media part's address: its URL, or its bytes as a data URL (ADR 0025, A3). */
export declare const addressOf: (part: ImagePart | FilePart) => string;
/** A tool result's output as text: a string as it is, any other value as JSON. */
export declare const outputText: (result: ToolResult) => string;
/** The fields a chat model call sets or depends on: the caller's `body` may not set them. */
export declare const CHAT_RESERVED: ReadonlySet<string>;
/** The request field that carries `maxOutputTokens`; endpoints differ on which one they honour. */
export type MaxTokensField = 'max_tokens' | 'max_completion_tokens';
/** The streamed chat-completions body for `modelId`. Options left unset are omitted. */
export declare function chatBody(modelId: string, request: ModelRequest, maxTokensField: MaxTokensField): JsonObject;
// mapping/responses-request.d.ts
import type { ModelRequest } from '@lugos/core';
import { type JsonObject } from './request.ts';
/** The fields an Open Responses model call sets or depends on: the caller's `body` may not. */
export declare const RESPONSES_RESERVED: ReadonlySet<string>;
/**
 * The streamed body for `modelId`, sending back the provider data of `source` only. Options left
 * unset are omitted; `seed` has no field.
 */
export declare function responsesBody(modelId: string, request: ModelRequest, source: string, reasoningText?: boolean): JsonObject;
// mapping/responses-stream.d.ts
import type { FinishReason, JsonValue, ModelStreamPart, ReportedUsage } from '@lugos/core';
type Call = {
    readonly index: number;
    readonly callId: string;
    readonly name: string;
    readonly input: string;
};
/** The end the terminal event gave: its finish reason, usage and output items. */
type Terminal = {
    readonly finishReason: FinishReason;
    readonly usage?: ReportedUsage;
    readonly output: readonly unknown[];
};
export type ResponsesState = {
    /** The `source` of the provider data this stream yields: `open-responses/<name>`. */
    readonly source: string;
    readonly reasoningText: boolean;
    readonly calls: readonly Call[];
    /** The `output_index` of the first message item, once one arrived. */
    readonly message?: number;
    readonly terminal?: Terminal;
};
export type ResponsesStep = {
    readonly state: ResponsesState;
    readonly parts: readonly ModelStreamPart[];
};
/** The state before a stream's first event, for provider data from `source`. */
export declare const responsesState: (source: string, reasoningText?: boolean) => ResponsesState;
/** A reasoning item as kept and sent back; raw `reasoning_text` only with `reasoningText`. */
export declare function reasoningItem(item: Readonly<Record<string, unknown>>, reasoningText: boolean): {
    type: string;
    summary: JsonValue[];
    encrypted_content?: string;
    content?: JsonValue[];
} | undefined;
/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export declare function readResponsesEvent(state: ResponsesState, data: string, status: number): ResponsesStep;
/** Whether the terminal event arrived: what follows it is not read. */
export declare const responsesFinished: (state: ResponsesState) => boolean;
/**
 * The parts that close the stream: each streamed function call in `output_index` order, then
 * the terminal output's calls that no streamed item carried, then `finish`. Without a terminal
 * event, the finish reason is `interrupted`; after `response.completed`, it is `tool-calls`
 * when any tool-call part was emitted.
 */
export declare function endOfResponses(state: ResponsesState): readonly ModelStreamPart[];
export {};
// mapping/retry.d.ts
/**
 * Milliseconds to wait before retry number `attempt` (0 for the first retry). A `Retry-After` in
 * seconds, up to 60 s, is honoured as is; otherwise the delay is 0.5 s doubled per attempt, capped
 * at 8 s, minus up to 25 % of jitter drawn from `random` (a number in [0, 1)).
 */
export declare function retryDelay(attempt: number, retryAfter: string | null, random: number): number;
// mapping/stream.d.ts
import type { ModelStreamPart, ReportedUsage } from '@lugos/core';
type PendingCall = {
    readonly index: number;
    readonly id: string;
    readonly name: string;
    readonly input: string;
};
export type ChunkState = {
    readonly calls: readonly PendingCall[];
    readonly finishReason?: string;
    readonly usage?: ReportedUsage;
    /** Whether `[DONE]` arrived. */
    readonly done: boolean;
};
export type ChunkStep = {
    readonly state: ChunkState;
    readonly parts: readonly ModelStreamPart[];
};
export declare const initialChunkState: ChunkState;
/** Folds one SSE `data` field. `status` is the HTTP status of the response being read. */
export declare function readEvent(state: ChunkState, data: string, status: number): ChunkStep;
/**
 * The parts that close the stream: each tool call in index order, passed through as sent, then
 * `finish`. Without a finish reason, the reason is `other` after `[DONE]`, `interrupted` without.
 */
export declare function endOfStream(state: ChunkState): readonly ModelStreamPart[];
export {};
// mapping/transcription.d.ts
import type { TranscriptionRequest, TranscriptionResponse } from '@lugos/core';
import { ProviderError } from './errors.ts';
/**
 * The file name sent for `mediaType`: `audio.<extension>`, since endpoints read the format from
 * the extension. The extension is the subtype without `x-`, except `mpeg` (mp3) and `wave` (wav).
 */
export declare function fileNameOf(mediaType: string): string;
/**
 * The form for `modelId`: `file`, `model`, `language` when set, and `response_format`, always
 * `verbose_json` so that segments come back when the endpoint has them.
 */
export declare function transcriptionForm(modelId: string, request: Omit<TranscriptionRequest, 'signal'>): FormData;
/**
 * The transcript of a 2xx response body: `text`, `language` when sent, and the start, end and
 * text of each segment, or no segments when none are returned. A ProviderError without a text
 * or with a malformed segment.
 */
export declare function transcriptionResponseOf(status: number, value: unknown): TranscriptionResponse | ProviderError;
// mapping/usage.d.ts
import type { ReportedUsage } from '@lugos/core';
declare const KEYS: readonly ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens'];
/** The field `key` of `value` when it is an object; a `null` detail object gives undefined. */
export declare const fieldOf: (value: unknown, key: string) => unknown;
/**
 * The counts that are numbers, each under its `Usage` name: a count that is absent or `null` is
 * unknown and left out. Undefined when neither total is a number.
 */
export declare function reportedUsage(counts: {
    readonly [K in (typeof KEYS)[number]]?: unknown;
}): ReportedUsage | undefined;
export {};
// transport/chat.d.ts
import type { ModelPort } from '@lugos/core';
import { type MaxTokensField } from '../mapping/request.ts';
import type { Transport } from './http.ts';
/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export declare function chatModel(transport: Transport, id: string, modelId: string, maxTokensField: MaxTokensField): ModelPort;
// transport/credentials.d.ts
import { LugosConfigError } from '@lugos/core';
import { ProviderError } from '../mapping/errors.ts';
import type { JsonObject } from '../mapping/request.ts';
/** A value the caller supplies on demand, synchronously or not. `signal` is the request's. */
export type Resolvable<T> = (options: {
    readonly signal: AbortSignal;
}) => T | Promise<T>;
/** One source of credentials: the provider's own options, or a model's overrides. */
export type CredentialOptions = {
    /** Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt. */
    readonly apiKey?: Resolvable<string>;
    /** Headers sent with every request, static or resolved at every attempt; applied after `apiKey`. */
    readonly headers?: Readonly<Record<string, string>> | Resolvable<Readonly<Record<string, string>>>;
};
/** Fields added to the body of a model call, static or resolved at every attempt. */
export type BodyOption = Readonly<JsonObject> | Resolvable<Readonly<JsonObject>>;
/** The options of a model call: credentials, and fields added to its body. */
export type ModelOptions = CredentialOptions & {
    /**
     * Fields added to the body of every model call (chat, Open Responses, Messages), for example
     * `safety_identifier`, `metadata` or `include`; applied after the provider's, shallowly. A
     * field the model sets is reserved and refused.
     */
    readonly body?: BodyOption;
};
/** A model call's own body fields, and the fields the caller's body may not set. */
export type ModelBody = {
    readonly fields: JsonObject;
    readonly reserved: ReadonlySet<string>;
};
/**
 * Checks a body option when its model is built: a function is read only at each attempt; an
 * object must not set a reserved field. Throws `LugosConfigError`.
 */
export declare function checkBody(where: string, body: unknown, reserved: ReadonlySet<string>): void;
/**
 * The JSON text of one attempt's body: the model's fields, then each source's in order. A
 * failing source gives `credentials_unavailable`; a reserved field, a `LugosConfigError` naming
 * it. Rejects with `signal.reason`, unwrapped, when the signal aborts.
 */
export declare function bodyFor(sources: readonly BodyOption[], body: ModelBody, signal: AbortSignal): Promise<string | ProviderError | LugosConfigError>;
/**
 * The headers of one attempt: each source in order, a later one winning whatever the case of its
 * names, then `content-type` and `accept`, which stay the adapter's. A failing source gives a
 * `credentials_unavailable` ProviderError whose message holds no header value. Rejects with
 * `signal.reason`, unwrapped, when the signal aborts while a source is being resolved.
 */
export declare function headersFor(sources: readonly CredentialOptions[], body: string | FormData, accept: string, signal: AbortSignal): Promise<Headers | ProviderError>;
// transport/http.d.ts
import type { LugosConfigError } from '@lugos/core';
import { ProviderError } from '../mapping/errors.ts';
import { type BodyOption, type CredentialOptions, type ModelBody } from './credentials.ts';
/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
/** The resolved provider configuration that every request uses. */
export type Transport = {
    /** The base URL without its query and trailing slashes; `query` is its query, or `''`. */
    readonly baseURL: string;
    readonly query: string;
    /** The provider's credentials, then a model's overrides: later sources win. */
    readonly credentials: readonly CredentialOptions[];
    /** The caller's body fields of model calls: the provider's, then a model's. */
    readonly bodies: readonly BodyOption[];
    /** Headers of the adapter's own, set after the caller's: a wire format's version. */
    readonly own?: Readonly<Record<string, string>>;
    readonly fetch: Fetch | undefined;
    readonly maxRetries: number;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random: () => number;
    /** The longest wait for the response headers of an attempt, in ms; none when undefined. */
    readonly timeoutMs?: number;
    /** The longest gap between two chunks of a streamed body, in ms; none when undefined. */
    readonly idleTimeoutMs?: number;
};
/** Waits `ms` milliseconds, or rejects with `signal.reason` as soon as the signal aborts. */
export declare function abortableSleep(ms: number, signal: AbortSignal): Promise<void>;
export declare const TIMED_OUT: unique symbol;
/**
 * Runs `work`, bounded by `ms` measured with the transport's `sleep`; no bound when `ms` is
 * undefined. Resolves to `TIMED_OUT` once the wait ends first, after aborting the signal `work`
 * received, which also follows `signal`. The wait is ended as soon as `work` settles.
 */
export declare function within<T>(transport: Transport, ms: number | undefined, signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T | typeof TIMED_OUT>;
/** A ProviderError of status 0 for a time limit: retryable, as a network error is. */
export declare function timedOut(message: string): ProviderError;
/** A failed post, and whether any request of it was sent (the core charges only those). */
export type Failure = {
    readonly failure: ProviderError | LugosConfigError;
    readonly requestSent: boolean;
};
/**
 * Posts a JSON string, a model call's body or a multipart form to `baseURL + path + query`,
 * accepting `accept`. Resolves to the first 2xx response, or to the Failure of the last attempt
 * once retries are exhausted or the failure is not retryable. Credentials or body fields that
 * cannot be resolved, and a reserved body field, fail at once, without a request. Rejects with
 * `signal.reason`, unwrapped, when the signal aborts. The credentials, the caller's body fields
 * and the fetch function are read at every attempt.
 */
export declare function post(transport: Transport, path: string, body: string | FormData | ModelBody, accept: string, signal: AbortSignal): Promise<Response | Failure>;
/**
 * Posts like `post`, then reads the 2xx body as JSON. Throws the ProviderError of a failure or of
 * a body that is not JSON, and `signal.reason`, unwrapped, when the signal aborts.
 */
export declare function postForJson(transport: Transport, path: string, body: string | FormData, signal: AbortSignal): Promise<{
    readonly status: number;
    readonly value: unknown;
}>;
// transport/media.d.ts
import type { EmbeddingPort, TranscriptionPort } from '@lugos/core';
import { type Transport } from './http.ts';
/** An EmbeddingPort for `modelId`, identified as `id`. `embed` rejects with a ProviderError. */
export declare function embeddingModel(transport: Transport, id: string, modelId: string): EmbeddingPort;
/** A TranscriptionPort for `modelId`, identified as `id`. `transcribe` rejects with ProviderError. */
export declare function transcriptionModel(transport: Transport, id: string, modelId: string): TranscriptionPort;
// transport/messages.d.ts
import type { ModelPort } from '@lugos/core';
import type { Transport } from './http.ts';
/**
 * A ModelPort for `modelId`, identified as `id`, whose provider data has `source`
 * (`messages/<name>`) and whose replies are at most `maxTokens` long. Nothing is sent before
 * iteration starts.
 */
export declare function messagesModel(transport: Transport, id: string, modelId: string, source: string, maxTokens: number): ModelPort;
// transport/provider.d.ts
import type { EmbeddingPort, ModelPort, TranscriptionPort } from '@lugos/core';
import { type MaxTokensField } from '../mapping/request.ts';
import { type CredentialOptions, type ModelOptions } from './credentials.ts';
import { type Fetch } from './http.ts';
/**
 * `apiKey` and `headers` are the credentials of every model; a model's own, given to `chat`,
 * `responses`, `messages`, `embedding` or `transcription`, are applied after them. Without `apiKey` and without an
 * `authorization` header, requests carry no `Authorization` header. `body` adds fields to every
 * model call's body (chat, Open Responses, Messages); a model's own `body` is applied after it.
 */
export type HttpProviderConfig = ModelOptions & {
    /**
     * The API root, for example `https://inference.example.com/v1`. Required: there is no default.
     * Its query, if any, is kept after each path; a fragment is refused.
     */
    readonly baseURL: string;
    /** The provider part of model ids (`<name>:<model>`). Default `openai-compatible`. */
    readonly name?: string;
    /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
    readonly fetch?: Fetch;
    /** Retries after a network error, 408, 409, 429 or 5xx, unless the error is not `retryable`. Default 2. */
    readonly maxRetries?: number;
    /**
     * Waits before a retry, and measures `timeoutMs` and `idleTimeoutMs`; it rejects with
     * `signal.reason` on abort. Default: a timer.
     */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    /**
     * The longest wait, in ms, for the response headers of each attempt; then the attempt fails as
     * a retryable ProviderError of status 0, and is retried like a network error. Default: none,
     * a request waits until its signal aborts.
     */
    readonly timeoutMs?: number;
    /**
     * The longest gap, in ms, between two chunks of a model call's streamed reply; then the model
     * call ends with a retryable ProviderError of status 0, after the parts already read. Default:
     * none.
     */
    readonly idleTimeoutMs?: number;
    /** A number in [0, 1) for retry jitter. Default `Math.random`. */
    readonly random?: () => number;
    /** The chat request field that carries `maxOutputTokens`. Default `'max_tokens'`; `responses` always sends `max_output_tokens`. */
    readonly maxTokensField?: MaxTokensField;
};
/** `reasoningText` keeps and sends back raw reasoning text, outside the 2026-04-24 schema. */
export type ResponsesOptions = ModelOptions & {
    readonly reasoningText?: boolean;
};
/** A Messages model's options: credentials, `body`, and its required `maxTokens`. */
export type MessagesOptions = ModelOptions & {
    readonly maxTokens: number;
};
/**
 * Each model takes optional credentials, and each model call's model optional `body` fields,
 * applied after the provider's for that model only.
 */
export type HttpProvider = {
    /** A streaming chat model, with id `<name>:<modelId>`. */
    chat(modelId: string, options?: ModelOptions): ModelPort;
    /**
     * A streaming Open Responses 2026-04-24 model (`POST /responses`), with id `<name>:<modelId>`;
     * its provider data has `source` `open-responses/<name>`.
     */
    responses(modelId: string, options?: ResponsesOptions): ModelPort;
    /**
     * A streaming Messages API model, version `2026-10-21` (`POST /messages`), with id
     * `<name>:<modelId>`; its provider data has `source` `messages/<name>`. `maxTokens`, a
     * positive integer, is required: the API needs `max_tokens` and lugos has no default.
     */
    messages(modelId: string, options: MessagesOptions): ModelPort;
    /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
    embedding(modelId: string, credentials?: CredentialOptions): EmbeddingPort;
    /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
    transcription(modelId: string, credentials?: CredentialOptions): TranscriptionPort;
};
/** An adapter for HTTP inference endpoints in three wire formats. It has no default URL, model or key. */
export declare function httpProvider(config: HttpProviderConfig): HttpProvider;
// transport/responses.d.ts
import type { ModelPort } from '@lugos/core';
import type { Transport } from './http.ts';
/**
 * A ModelPort for `modelId`, identified as `id`, whose provider data has `source`
 * (`open-responses/<name>`). Nothing is sent before iteration starts.
 */
export declare function responsesModel(transport: Transport, id: string, modelId: string, source: string, reasoningText: boolean): ModelPort;
// transport/sse.d.ts
import type { ModelStreamPart } from '@lugos/core';
import type { ModelBody } from './credentials.ts';
import { type Transport } from './http.ts';
/** A wire format's reading of a stream: a pure fold over each event's `data` field. */
export type EventFold<State> = {
    readonly initial: State;
    /** Folds one `data` field; `status` is the HTTP status of the response being read. */
    read(state: State, data: string, status: number): {
        readonly state: State;
        readonly parts: readonly ModelStreamPart[];
    };
    /** Whether the stream has said all it will: the rest of the body is not read. */
    finished(state: State): boolean;
    /** The parts that close the stream, `finish` last. */
    end(state: State): readonly ModelStreamPart[];
};
/**
 * Maps the body with `body()`, posts it to `path` and yields the folded parts. A body the wire
 * format cannot carry (a ProviderError thrown by the mapping, not sent and not charged), a failed
 * post, a body that cannot be read and an `error` part each end the stream with one `error` part.
 * Once `signal` aborts, iteration rejects with `signal.reason` and yields nothing more; it is
 * checked before posting.
 */
export declare function streamParts<State>(transport: Transport, path: string, body: () => ModelBody, signal: AbortSignal, fold: EventFold<State>): AsyncGenerator<ModelStreamPart>;
