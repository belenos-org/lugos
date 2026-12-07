// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/provider-http. Only what this file exports is public.

export type { ProviderErrorCode, ProviderErrorOptions } from './mapping/errors.ts'
export { ProviderError } from './mapping/errors.ts'
export type { JsonObject, MaxTokensField } from './mapping/request.ts'
export type {
  BodyOption,
  CredentialOptions,
  ModelOptions,
  Resolvable,
} from './transport/credentials.ts'
export type { Fetch } from './transport/http.ts'
export type {
  HttpProvider,
  HttpProviderConfig,
  MessagesOptions,
  ResponsesOptions,
} from './transport/provider.ts'
export { httpProvider } from './transport/provider.ts'
