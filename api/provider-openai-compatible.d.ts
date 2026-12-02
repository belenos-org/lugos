// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// index.d.ts
export type { ProviderErrorCode, ProviderErrorOptions } from './mapping/errors.ts';
export { ProviderError } from './mapping/errors.ts';
export type { CredentialOptions, Resolvable } from './transport/credentials.ts';
export type { Fetch } from './transport/http.ts';
export type { OpenAICompatibleConfig, OpenAICompatibleProvider } from './transport/provider.ts';
export { openAICompatible } from './transport/provider.ts';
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
/** `credentials_unavailable` when the caller's credentials could not be resolved. */
export type ProviderErrorCode = 'provider_error' | 'credentials_unavailable';
export type ProviderErrorOptions = {
    /** Default `provider_error`. */
    readonly code?: ProviderErrorCode;
    readonly status: number;
    readonly message: string;
    readonly providerCode?: string;
    readonly cause?: unknown;
};
/**
 * A failed exchange with the provider: carried by a stream's `error` part, thrown by `embed` and
 * `transcribe`. `code` is `provider_error`, or `credentials_unavailable` when the caller's
 * credentials could not be resolved, in which case no request was sent. `status` is the HTTP
 * status, or 0 when no response arrived. `providerCode` is the provider's own error code or type,
 * when it sent one. `retryable` tells whether the provider retries such a failure: never for
 * credentials.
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
 * Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
 * code }`. The provider code is its string `code`, else its `type`. Returns undefined otherwise.
 */
export declare function errorFromEnvelope(status: number, value: unknown): ProviderError | undefined;
/** The ProviderError for a non-2xx response with this body text. */
export declare function errorFromResponse(status: number, body: string): ProviderError;
// mapping/request.d.ts
import type { JsonValue, ModelRequest } from '@lugos/core';
export type JsonObject = {
    readonly [key: string]: JsonValue;
};
/** The request field that carries `maxOutputTokens`; endpoints differ on which one they honour. */
export type MaxTokensField = 'max_tokens' | 'max_completion_tokens';
/** The streamed chat-completions body for `modelId`. Options left unset are omitted. */
export declare function chatBody(modelId: string, request: ModelRequest, maxTokensField: MaxTokensField): JsonObject;
// mapping/responses-request.d.ts
import type { ModelRequest } from '@lugos/core';
import type { JsonObject } from './request.ts';
/** The streamed body for `modelId`. Options left unset are omitted; `seed` has no field. */
export declare function responsesBody(modelId: string, request: ModelRequest): JsonObject;
// mapping/responses-stream.d.ts
import type { FinishReason, ModelStreamPart, ReportedUsage } from '@lugos/core';
type Call = {
    readonly index: number;
    readonly itemId: string;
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
    readonly calls: readonly Call[];
    readonly terminal?: Terminal;
};
export type ResponsesStep = {
    readonly state: ResponsesState;
    readonly parts: readonly ModelStreamPart[];
};
export declare const initialResponsesState: ResponsesState;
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
// transport/chat.d.ts
import type { ModelPort } from '@lugos/core';
import { type MaxTokensField } from '../mapping/request.ts';
import type { Transport } from './http.ts';
/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export declare function chatModel(transport: Transport, id: string, modelId: string, maxTokensField: MaxTokensField): ModelPort;
// transport/credentials.d.ts
import { ProviderError } from '../mapping/errors.ts';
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
/**
 * The headers of one attempt: each source in order, a later one winning whatever the case of its
 * names, then `content-type` and `accept`, which stay the adapter's. A failing source gives a
 * `credentials_unavailable` ProviderError whose message holds no header value. Rejects with
 * `signal.reason`, unwrapped, when the signal aborts while a source is being resolved.
 */
export declare function headersFor(sources: readonly CredentialOptions[], body: string | FormData, accept: string, signal: AbortSignal): Promise<Headers | ProviderError>;
// transport/http.d.ts
import { ProviderError } from '../mapping/errors.ts';
import { type CredentialOptions } from './credentials.ts';
/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
/** The resolved provider configuration that every request uses. */
export type Transport = {
    readonly baseURL: string;
    /** The provider's credentials, then a model's overrides: later sources win. */
    readonly credentials: readonly CredentialOptions[];
    readonly fetch: Fetch | undefined;
    readonly maxRetries: number;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random: () => number;
};
/** Waits `ms` milliseconds, or rejects with `signal.reason` as soon as the signal aborts. */
export declare function abortableSleep(ms: number, signal: AbortSignal): Promise<void>;
/** A failed post, and whether any request of it was sent (the core charges only those). */
export type Failure = {
    readonly failure: ProviderError;
    readonly requestSent: boolean;
};
/**
 * Posts a JSON string or a multipart form to `baseURL + path`, accepting `accept`. Resolves to
 * the first 2xx response, or to the Failure of the last attempt once retries are exhausted or the
 * failure is not retryable. Credentials that cannot be resolved fail at once, without a request.
 * Rejects with `signal.reason`, unwrapped, when the signal aborts. The credentials and the fetch
 * function are read at every attempt.
 */
export declare function post(transport: Transport, path: string, body: string | FormData, accept: string, signal: AbortSignal): Promise<Response | Failure>;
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
// transport/provider.d.ts
import type { EmbeddingPort, ModelPort, TranscriptionPort } from '@lugos/core';
import type { MaxTokensField } from '../mapping/request.ts';
import type { CredentialOptions } from './credentials.ts';
import { type Fetch } from './http.ts';
/**
 * `apiKey` and `headers` are the credentials of every model; a model's own, given to `chat`,
 * `responses`, `embedding` or `transcription`, are applied after them. Without `apiKey` and without an
 * `authorization` header, requests carry no `Authorization` header.
 */
export type OpenAICompatibleConfig = CredentialOptions & {
    /** The API root, for example `https://inference.example.com/v1`. Required: there is no default. */
    readonly baseURL: string;
    /** The provider part of model ids (`<name>:<model>`). Default `openai-compatible`. */
    readonly name?: string;
    /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
    readonly fetch?: Fetch;
    /** Retries after a network error, 408, 409, 429 or 5xx. Default 2. */
    readonly maxRetries?: number;
    /** Waits before a retry and rejects with `signal.reason` on abort. Default: a timer. */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** A number in [0, 1) for retry jitter. Default `Math.random`. */
    readonly random?: () => number;
    /** The chat request field that carries `maxOutputTokens`. Default `'max_tokens'`; `responses` always sends `max_output_tokens`. */
    readonly maxTokensField?: MaxTokensField;
};
/** Each model takes optional credentials, applied after the provider's for that model only. */
export type OpenAICompatibleProvider = {
    /** A streaming chat model, with id `<name>:<modelId>`. */
    chat(modelId: string, credentials?: CredentialOptions): ModelPort;
    /** A streaming Open Responses 2026-04-24 model (`POST /responses`), with id `<name>:<modelId>`. */
    responses(modelId: string, credentials?: CredentialOptions): ModelPort;
    /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
    embedding(modelId: string, credentials?: CredentialOptions): EmbeddingPort;
    /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
    transcription(modelId: string, credentials?: CredentialOptions): TranscriptionPort;
};
/** An adapter for an OpenAI-compatible endpoint. It has no default URL, model or key. */
export declare function openAICompatible(config: OpenAICompatibleConfig): OpenAICompatibleProvider;
// transport/responses.d.ts
import type { ModelPort } from '@lugos/core';
import type { Transport } from './http.ts';
/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export declare function responsesModel(transport: Transport, id: string, modelId: string): ModelPort;
// transport/sse.d.ts
import type { ModelStreamPart } from '@lugos/core';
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
 * Posts `body` to `path` and yields the folded parts. A failed post, a body that cannot be read
 * and an `error` part each end the stream with one `error` part. Once `signal` aborts, iteration
 * rejects with `signal.reason` and yields nothing more; it is checked before posting.
 */
export declare function streamParts<State>(transport: Transport, path: string, body: string, signal: AbortSignal, fold: EventFold<State>): AsyncGenerator<ModelStreamPart>;
