// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// index.d.ts
export type { FallbackOptions } from './runtime/fallback-model.ts';
export { fallbackModel } from './runtime/fallback-model.ts';
export { routedModel } from './runtime/routed-model.ts';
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
