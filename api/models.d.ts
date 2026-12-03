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
export type { FallbackOptions } from './runtime/fallback-model.ts';
export { fallbackModel } from './runtime/fallback-model.ts';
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
 * (a `finish` with unified `stop` or `tool-calls`, JSON provider data), starts `set` when the
 * `finish` arrives without awaiting it, and replays with the `finish` usage set to zero. A failing
 * cache, or an invalid stored entry, is a miss reported to `onError`. `id` is the port's.
 */
export declare function cachedModel(port: ModelPort, cache: ModelCache, options?: CachedModelOptions): ModelPort;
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
