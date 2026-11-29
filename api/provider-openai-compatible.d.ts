// SPDX-License-Identifier: CECILL-C
// index.d.ts
export type { ProviderErrorOptions } from './mapping/errors.ts';
export { ProviderError } from './mapping/errors.ts';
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
export type ProviderErrorOptions = {
    readonly status: number;
    readonly message: string;
    readonly providerCode?: string;
    readonly cause?: unknown;
};
/**
 * A failed exchange with the provider: carried by a stream's `error` part, thrown by `embed` and
 * `transcribe`. `code` is always `provider_error`. `status` is the HTTP status, or 0 when no
 * response arrived (a network error). `providerCode` is the provider's own error code or type,
 * when it sent one. `retryable` tells whether the status is one the provider retries.
 */
export declare class ProviderError extends LugosError {
    readonly name: string;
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
/** The streamed chat-completions body for `modelId`. Options left unset are omitted. */
export declare function chatBody(modelId: string, request: ModelRequest): JsonObject;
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
import { type Transport } from './http.ts';
/** A ModelPort for `modelId`, identified as `id`. Nothing is sent before iteration starts. */
export declare function chatModel(transport: Transport, id: string, modelId: string): ModelPort;
// transport/http.d.ts
import { ProviderError } from '../mapping/errors.ts';
/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
/** The resolved provider configuration that every request uses. */
export type Transport = {
    readonly baseURL: string;
    readonly apiKey: () => string;
    readonly fetch: Fetch | undefined;
    readonly headers: Readonly<Record<string, string>>;
    readonly maxRetries: number;
    readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly random: () => number;
};
/** Waits `ms` milliseconds, or rejects with `signal.reason` as soon as the signal aborts. */
export declare function abortableSleep(ms: number, signal: AbortSignal): Promise<void>;
/**
 * Posts a JSON string or a multipart form to `baseURL + path`. Resolves to the first 2xx
 * response, or to the ProviderError of the last failure once retries are exhausted or the failure
 * is not retryable. Rejects with `signal.reason`, unwrapped, when the signal aborts. The key and
 * the fetch function are read at every attempt.
 */
export declare function post(transport: Transport, path: string, body: string | FormData, signal: AbortSignal): Promise<Response | ProviderError>;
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
import { type Fetch } from './http.ts';
export type OpenAICompatibleConfig = {
    /** The API root, for example `https://api.scaleway.ai/v1`. Required: there is no default. */
    readonly baseURL: string;
    /** Returns the API key. Called at every HTTP request, never at construction. */
    readonly apiKey: () => string;
    /** The provider part of model ids (`<name>:<model>`), the price-table key. Default `openai-compatible`. */
    readonly name?: string;
    /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
    readonly fetch?: Fetch;
    /** Extra headers sent with every request; they override the provider's own. */
    readonly headers?: Readonly<Record<string, string>>;
    /** Retries after a network error, 408, 409, 429 or 5xx. Default 2. */
    readonly maxRetries?: number;
    /** Waits before a retry and rejects with `signal.reason` on abort. Default: a timer. */
    readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    /** A number in [0, 1) for retry jitter. Default `Math.random`. */
    readonly random?: () => number;
};
export type OpenAICompatibleProvider = {
    /** A streaming chat model, with id `<name>:<modelId>`. */
    chat(modelId: string): ModelPort;
    /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
    embedding(modelId: string): EmbeddingPort;
    /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
    transcription(modelId: string): TranscriptionPort;
};
/** An adapter for an OpenAI-compatible endpoint. It has no default URL, model or key. */
export declare function openAICompatible(config: OpenAICompatibleConfig): OpenAICompatibleProvider;
