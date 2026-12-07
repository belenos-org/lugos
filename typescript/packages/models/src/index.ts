// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/models. Only what this file exports is public.

export type { CachedModelOptions, ModelCache } from './runtime/cached-model.ts'
export { cachedModel } from './runtime/cached-model.ts'
export type { CachedPromptSourceOptions } from './runtime/cached-prompt-source.ts'
export { cachedPromptSource } from './runtime/cached-prompt-source.ts'
export type { FallbackOptions } from './runtime/fallback-model.ts'
export { fallbackModel } from './runtime/fallback-model.ts'
export type { Prompt, PromptRef, PromptSource } from './runtime/prompt-source.ts'
export type { RateLimiter } from './runtime/rate-limited.ts'
export { rateLimited } from './runtime/rate-limited.ts'
export { routedModel } from './runtime/routed-model.ts'
