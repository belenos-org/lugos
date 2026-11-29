// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/provider-openai-compatible. Only what this file exports is public.

export type { ProviderErrorOptions } from './mapping/errors.ts'
export { ProviderError } from './mapping/errors.ts'
export type { Fetch } from './transport/http.ts'
export type { OpenAICompatibleConfig, OpenAICompatibleProvider } from './transport/provider.ts'
export { openAICompatible } from './transport/provider.ts'
