// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The provider factory: validates the configuration and performs no I/O until a model is called.
import type { EmbeddingPort, ModelPort, TranscriptionPort } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import type { MaxTokensField } from '../mapping/request.ts'
import { chatModel } from './chat.ts'
import type { CredentialOptions } from './credentials.ts'
import { abortableSleep, type Fetch, type Transport } from './http.ts'
import { embeddingModel, transcriptionModel } from './media.ts'
import { responsesModel } from './responses.ts'

/**
 * `apiKey` and `headers` are the credentials of every model; a model's own, given to `chat`,
 * `responses`, `embedding` or `transcription`, are applied after them. Without `apiKey` and without an
 * `authorization` header, requests carry no `Authorization` header.
 */
export type OpenAICompatibleConfig = CredentialOptions & {
  /** The API root, for example `https://inference.example.com/v1`. Required: there is no default. */
  readonly baseURL: string
  /** The provider part of model ids (`<name>:<model>`). Default `openai-compatible`. */
  readonly name?: string
  /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
  readonly fetch?: Fetch
  /** Retries after a network error, 408, 409, 429 or 5xx. Default 2. */
  readonly maxRetries?: number
  /** Waits before a retry and rejects with `signal.reason` on abort. Default: a timer. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** A number in [0, 1) for retry jitter. Default `Math.random`. */
  readonly random?: () => number
  /** The chat request field that carries `maxOutputTokens`. Default `'max_tokens'`; `responses` always sends `max_output_tokens`. */
  readonly maxTokensField?: MaxTokensField
}

/** Each model takes optional credentials, applied after the provider's for that model only. */
export type OpenAICompatibleProvider = {
  /** A streaming chat model, with id `<name>:<modelId>`. */
  chat(modelId: string, credentials?: CredentialOptions): ModelPort
  /** A streaming Open Responses 2026-04-24 model (`POST /responses`), with id `<name>:<modelId>`. */
  responses(modelId: string, credentials?: CredentialOptions): ModelPort
  /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
  embedding(modelId: string, credentials?: CredentialOptions): EmbeddingPort
  /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
  transcription(modelId: string, credentials?: CredentialOptions): TranscriptionPort
}

function baseURLOf(baseURL: unknown): string {
  if (typeof baseURL !== 'string' || !URL.canParse(baseURL)) {
    throw new LugosConfigError('openAICompatible: baseURL must be an absolute URL')
  }
  return baseURL.replace(/\/+$/, '')
}

/** Checks the credential options' types; their values are read only at each request. */
function credentialsOf(where: string, options: CredentialOptions | undefined): CredentialOptions {
  const { apiKey, headers } = options ?? {}
  if (apiKey !== undefined && typeof apiKey !== 'function') {
    throw new LugosConfigError(`${where}: apiKey must be a function returning the key`)
  }
  const isHeaders =
    typeof headers === 'function' || (typeof headers === 'object' && headers !== null)
  if (headers !== undefined && !isHeaders) {
    throw new LugosConfigError(`${where}: headers must be an object or a function returning one`)
  }
  return { ...(apiKey && { apiKey }), ...(headers && { headers }) }
}

function idOf(modelId: string): string {
  if (modelId === '') throw new LugosConfigError('openAICompatible: modelId must not be empty')
  return modelId
}

/** An adapter for an OpenAI-compatible endpoint. It has no default URL, model or key. */
export function openAICompatible(config: OpenAICompatibleConfig): OpenAICompatibleProvider {
  const { name = 'openai-compatible', maxRetries = 2, maxTokensField = 'max_tokens' } = config
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new LugosConfigError('openAICompatible: maxRetries must be a non-negative integer')
  }
  if (name === '') throw new LugosConfigError('openAICompatible: name must not be empty')
  if (maxTokensField !== 'max_tokens' && maxTokensField !== 'max_completion_tokens') {
    throw new LugosConfigError(
      "openAICompatible: maxTokensField must be 'max_tokens' or 'max_completion_tokens'",
    )
  }
  const transport: Transport = {
    baseURL: baseURLOf(config.baseURL),
    credentials: [credentialsOf('openAICompatible', config)],
    fetch: config.fetch,
    maxRetries,
    sleep: config.sleep ?? abortableSleep,
    random: config.random ?? Math.random,
  }
  /** The transport of one model: the provider's, with that model's credentials applied last. */
  const scoped = (credentials: CredentialOptions | undefined): Transport =>
    credentials === undefined
      ? transport
      : {
          ...transport,
          credentials: [...transport.credentials, credentialsOf('openAICompatible', credentials)],
        }
  return {
    chat(modelId, credentials) {
      return chatModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId, maxTokensField)
    },
    responses(modelId, credentials) {
      return responsesModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId)
    },
    embedding(modelId, credentials) {
      return embeddingModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId)
    },
    transcription(modelId, credentials) {
      return transcriptionModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId)
    },
  }
}
