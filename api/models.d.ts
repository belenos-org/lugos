// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// domain/complete-reply.d.ts
import type { ModelStreamPart } from '@lugos/core';
/**
 * Whether `value` is a complete reply worth replaying: an array of parts whose only `finish` or
 * `error` part is its last, a `finish` with unified `stop` or `tool-calls`, and whose every
 * `provider-data` part holds JSON data.
 */
export declare function isCompleteReply(value: unknown): value is readonly ModelStreamPart[];
// index.d.ts
export type { CachedModelOptions, ModelCache } from './runtime/cached-model.ts';
export { cachedModel } from './runtime/cached-model.ts';
export type { CachedPromptSourceOptions } from './runtime/cached-prompt-source.ts';
export { cachedPromptSource } from './runtime/cached-prompt-source.ts';
export type { FallbackOptions } from './runtime/fallback-model.ts';
export { fallbackModel } from './runtime/fallback-model.ts';
export type { Prompt, PromptRef, PromptSource } from './runtime/prompt-source.ts';
export type { RateLimiter } from './runtime/rate-limited.ts';
export { rateLimited } from './runtime/rate-limited.ts';
export { routedModel } from './runtime/routed-model.ts';
// runtime/cached-model.d.ts
import { type ModelPort, type ModelRequest, type ModelStreamPart } from '@lugos/core';
/** The caller's store of complete replies, by key. lugos ships no store and no lifetime. */
export type ModelCache = {
    get(key: string): Promise<readonly ModelStreamPart[] | undefined>;
    set(key: string, parts: readonly ModelStreamPart[]): Promise<void>;
};
export type CachedModelOptions = {
    /** The key of a model call. Default: the SHA-256 hex of `[port.id, request without signal]`. */
    readonly key?: (request: ModelRequest) => string | Promise<string>;
    /** Receives each cache failure: a rejecting `get` or `set`, or an invalid stored entry. */
    readonly onError?: (error: unknown) => void;
};
/**
 * A port that replays a stored reply instead of calling `port`. It stores only a complete reply
 * (a `finish` with unified `stop` or `tool-calls` as its last part, JSON provider data), starts
 * `set` when the stream ends without awaiting it, and replays with the `finish` usage set to zero. A failing
 * cache, or an invalid stored entry, is a miss reported to `onError`. `id` is the port's.
 */
export declare function cachedModel(port: ModelPort, cache: ModelCache, options?: CachedModelOptions): ModelPort;
// runtime/cached-prompt-source.d.ts
import { type Clock } from '@lugos/core';
import type { Prompt, PromptRef, PromptSource } from './prompt-source.ts';
export type CachedPromptSourceOptions = {
    /** How long a prompt fetched by label or bare name stays fresh, in ms; a version never expires. */
    readonly maxAgeMs: number;
    /** Measures the age of entries; lugos reads no clock of its own. */
    readonly clock: Clock;
    /**
     * A caller-bundled prompt for a miss whose source call fails, returned unmodified and never
     * cached. Not used for `prompt_not_found`, `config_invalid`, or once the caller's signal aborts.
     */
    readonly fallback?: (ref: PromptRef) => Prompt | Promise<Prompt>;
    /** Receives each source failure that no caller sees: a failed revalidation, or a miss answered by `fallback`. */
    readonly onError?: (error: unknown) => void;
};
/**
 * A prompt source that caches what `source` resolves, by reference: a version forever, a label
 * or a bare name for `maxAgeMs`, then served stale while one revalidation runs. Concurrent misses
 * of one reference share one source call, which receives no signal: each caller races its own.
 * Failures are never cached, and the cache grows by one entry per distinct reference.
 */
export declare function cachedPromptSource(source: PromptSource, options: CachedPromptSourceOptions): PromptSource;
// runtime/fallback-model.d.ts
import { type ModelPort } from '@lugos/core';
export type FallbackOptions = {
    /** Whether a failure before the first part moves on to the next port. Default: `retryable === true`. */
    readonly shouldFallBack?: (error: unknown) => boolean;
    /** Called at each switch, with the failure and the port that failed. */
    readonly onFallBack?: (error: unknown, port: ModelPort) => void;
};
/**
 * A port that tries `ports` in order. It moves to the next port only before the first part: when
 * the current one throws, or yields an `error` part first, and `shouldFallBack` accepts the
 * failure. After any part, the stream passes through unchanged. On abort it rejects with
 * `signal.reason` and calls no other port. The last port's failure surfaces in its own form.
 * `id` is the first port's.
 */
export declare function fallbackModel(ports: readonly ModelPort[], options?: FallbackOptions): ModelPort;
// runtime/hash.d.ts
/** The SHA-256 of the UTF-8 encoding of `text`, in lower-case hexadecimal. */
export declare function sha256(text: string): Promise<string>;
// runtime/prompt-source.d.ts
/**
 * A prompt by name, and by an immutable `version` or a movable `label`, never both. With neither,
 * the source decides what the name resolves to.
 */
export type PromptRef = {
    readonly name: string;
    readonly version?: string;
    readonly label?: undefined;
} | {
    readonly name: string;
    readonly label: string;
    readonly version?: undefined;
};
/** A resolved prompt: always a concrete immutable `version`, with the `label` it was resolved through. */
export type Prompt = {
    readonly name: string;
    readonly version: string;
    readonly text: string;
    readonly label?: string;
};
/** The caller's store of prompts, which hold only the application's own trusted text. */
export interface PromptSource {
    /**
     * Resolves `ref`. A missing name, version or label rejects with a `LugosError` coded
     * `prompt_not_found`; a reference with both `version` and `label` with a `LugosConfigError`;
     * an aborted `signal` with `signal.reason`, unwrapped.
     */
    get(ref: PromptRef, options?: {
        readonly signal?: AbortSignal;
    }): Promise<Prompt>;
}
// runtime/rate-limited.d.ts
import type { ModelPort, ModelRequest, ReportedUsage } from '@lugos/core';
/** The caller's limiter. lugos sets no rate, bucket, estimate or wait policy. */
export type RateLimiter = {
    /**
     * Settles when the model call may start; on abort, rejects with `signal.reason`. It may return
     * a `release`, called exactly once when the stream ends or the signal aborts.
     */
    acquire(request: ModelRequest, signal: AbortSignal): Promise<void | (() => void)>;
    /** Receives a `finish` part's usage, when it has one, before that part is yielded. */
    record?(usage: ReportedUsage, request: ModelRequest): void;
};
/**
 * A port that waits for `limiter.acquire` before calling `port`, and calls the `release` it
 * returns exactly once: when the stream ends in any way, an early `break` included, or on the
 * signal's `abort` event, whichever comes first. `id` is the port's.
 */
export declare function rateLimited(port: ModelPort, limiter: RateLimiter): ModelPort;
// runtime/routed-model.d.ts
import type { ModelPort, ModelRequest } from '@lugos/core';
/**
 * A port that hands each model call to the port `choose(request)` returns, and yields its parts
 * unchanged. `choose` is called when the stream is first read; when it throws, the stream rejects
 * with its error and no port is called. `id` is the caller's.
 */
export declare function routedModel(choose: (request: ModelRequest) => ModelPort, options: {
    readonly id: string;
}): ModelPort;
