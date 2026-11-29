// SPDX-License-Identifier: CECILL-C
// The provider factory: validates the configuration and performs no I/O until a model is called.
import type { EmbeddingPort, ModelPort, TranscriptionPort } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { chatModel } from './chat.ts'
import { abortableSleep, type Fetch, type Transport } from './http.ts'
import { embeddingModel, transcriptionModel } from './media.ts'

export type OpenAICompatibleConfig = {
  /** The API root, for example `https://api.scaleway.ai/v1`. Required: there is no default. */
  readonly baseURL: string
  /** Returns the API key. Called at every HTTP request, never at construction. */
  readonly apiKey: () => string
  /** The provider part of model ids (`<name>:<model>`), the price-table key. Default `openai-compatible`. */
  readonly name?: string
  /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
  readonly fetch?: Fetch
  /** Extra headers sent with every request; they override the provider's own. */
  readonly headers?: Readonly<Record<string, string>>
  /** Retries after a network error, 408, 409, 429 or 5xx. Default 2. */
  readonly maxRetries?: number
  /** Waits before a retry and rejects with `signal.reason` on abort. Default: a timer. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /** A number in [0, 1) for retry jitter. Default `Math.random`. */
  readonly random?: () => number
}

export type OpenAICompatibleProvider = {
  /** A streaming chat model, with id `<name>:<modelId>`. */
  chat(modelId: string): ModelPort
  /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
  embedding(modelId: string): EmbeddingPort
  /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
  transcription(modelId: string): TranscriptionPort
}

function baseURLOf(baseURL: unknown): string {
  if (typeof baseURL !== 'string' || !URL.canParse(baseURL)) {
    throw new LugosConfigError('openAICompatible: baseURL must be an absolute URL')
  }
  return baseURL.replace(/\/+$/, '')
}

function idOf(modelId: string): string {
  if (modelId === '') throw new LugosConfigError('openAICompatible: modelId must not be empty')
  return modelId
}

/** An adapter for an OpenAI-compatible endpoint. It has no default URL, model or key. */
export function openAICompatible(config: OpenAICompatibleConfig): OpenAICompatibleProvider {
  const { name = 'openai-compatible', maxRetries = 2 } = config
  if (typeof config.apiKey !== 'function') {
    throw new LugosConfigError('openAICompatible: apiKey must be a function returning the key')
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new LugosConfigError('openAICompatible: maxRetries must be a non-negative integer')
  }
  if (name === '') throw new LugosConfigError('openAICompatible: name must not be empty')
  const transport: Transport = {
    baseURL: baseURLOf(config.baseURL),
    apiKey: config.apiKey,
    fetch: config.fetch,
    headers: config.headers ?? {},
    maxRetries,
    sleep: config.sleep ?? abortableSleep,
    random: config.random ?? Math.random,
  }
  return {
    chat(modelId) {
      return chatModel(transport, `${name}:${idOf(modelId)}`, modelId)
    },
    embedding(modelId) {
      return embeddingModel(transport, `${name}:${idOf(modelId)}`, modelId)
    },
    transcription(modelId) {
      return transcriptionModel(transport, `${name}:${idOf(modelId)}`, modelId)
    },
  }
}
