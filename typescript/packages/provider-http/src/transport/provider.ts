// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The provider factory: validates the configuration and performs no I/O until a model is called.
import type { EmbeddingPort, ModelPort, TranscriptionPort } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { MESSAGES_RESERVED } from '../mapping/messages-request.ts'
import { CHAT_RESERVED, type MaxTokensField } from '../mapping/request.ts'
import { RESPONSES_RESERVED } from '../mapping/responses-request.ts'
import { chatModel } from './chat.ts'
import { type CredentialOptions, checkBody, type ModelOptions } from './credentials.ts'
import { abortableSleep, type Fetch, type Transport } from './http.ts'
import { embeddingModel, transcriptionModel } from './media.ts'
import { messagesModel } from './messages.ts'
import { responsesModel } from './responses.ts'

/**
 * `apiKey` and `headers` are the credentials of every model; a model's own, given to `chat`,
 * `responses`, `messages`, `embedding` or `transcription`, are applied after them. Without `apiKey` and without an
 * `authorization` header, requests carry no `Authorization` header. `body` adds fields to every
 * model call's body (chat, Open Responses, Messages); a model's own `body` is applied after it.
 */
export type HttpProviderConfig = ModelOptions & {
  /**
   * The API root, for example `https://inference.example.com/v1`. Required: there is no default.
   * Its query, if any, is kept after each path; a fragment is refused.
   */
  readonly baseURL: string
  /** The provider part of model ids (`<name>:<model>`). Default `openai-compatible`. */
  readonly name?: string
  /** The fetch function to call. Default: `globalThis.fetch`, read at each request. */
  readonly fetch?: Fetch
  /** Retries after a network error, 408, 409, 429 or 5xx, unless the error is not `retryable`. Default 2. */
  readonly maxRetries?: number
  /**
   * Waits before a retry, and measures `timeoutMs` and `idleTimeoutMs`; it rejects with
   * `signal.reason` on abort. Default: a timer.
   */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  /**
   * The longest wait, in ms, for the response headers of each attempt; then the attempt fails as
   * a retryable ProviderError of status 0, and is retried like a network error. Default: none,
   * a request waits until its signal aborts.
   */
  readonly timeoutMs?: number
  /**
   * The longest gap, in ms, between two chunks of a model call's streamed reply; then the model
   * call ends with a retryable ProviderError of status 0, after the parts already read. Default:
   * none.
   */
  readonly idleTimeoutMs?: number
  /** A number in [0, 1) for retry jitter. Default `Math.random`. */
  readonly random?: () => number
  /** The chat request field that carries `maxOutputTokens`. Default `'max_tokens'`; `responses` always sends `max_output_tokens`. */
  readonly maxTokensField?: MaxTokensField
}

/** `reasoningText` keeps and sends back raw reasoning text, outside the 2026-04-24 schema. */
export type ResponsesOptions = ModelOptions & { readonly reasoningText?: boolean }

/** A Messages model's options: credentials, `body`, and its required `maxTokens`. */
export type MessagesOptions = ModelOptions & { readonly maxTokens: number }

/**
 * Each model takes optional credentials, and each model call's model optional `body` fields,
 * applied after the provider's for that model only.
 */
export type HttpProvider = {
  /** A streaming chat model, with id `<name>:<modelId>`. */
  chat(modelId: string, options?: ModelOptions): ModelPort
  /**
   * A streaming Open Responses 2026-04-24 model (`POST /responses`), with id `<name>:<modelId>`;
   * its provider data has `source` `open-responses/<name>`.
   */
  responses(modelId: string, options?: ResponsesOptions): ModelPort
  /**
   * A streaming Messages API model, version `2026-10-21` (`POST /messages`), with id
   * `<name>:<modelId>`; its provider data has `source` `messages/<name>`. `maxTokens`, a
   * positive integer, is required: the API needs `max_tokens` and lugos has no default.
   */
  messages(modelId: string, options: MessagesOptions): ModelPort
  /** An embedding model (`POST /embeddings`), with id `<name>:<modelId>`. */
  embedding(modelId: string, credentials?: CredentialOptions): EmbeddingPort
  /** A speech-to-text model (`POST /audio/transcriptions`), with id `<name>:<modelId>`. */
  transcription(modelId: string, credentials?: CredentialOptions): TranscriptionPort
}

/** The base URL without its query and trailing slashes, and its query (`?…`, or `''`). */
function baseURLOf(baseURL: unknown): { readonly baseURL: string; readonly query: string } {
  if (typeof baseURL !== 'string' || !URL.canParse(baseURL)) {
    throw new LugosConfigError('httpProvider: baseURL must be an absolute URL')
  }
  if (baseURL.includes('#')) {
    throw new LugosConfigError('httpProvider: baseURL must not have a fragment')
  }
  const at = baseURL.indexOf('?')
  const path = at < 0 ? baseURL : baseURL.slice(0, at)
  return { baseURL: path.replace(/\/+$/, ''), query: at < 0 ? '' : baseURL.slice(at) }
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

/** A time limit: undefined, or a positive number of milliseconds. */
function limitOf(option: string, value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !(value > 0) || !Number.isFinite(value)) {
    throw new LugosConfigError(`httpProvider: ${option} must be a positive number of milliseconds`)
  }
  return value
}

function idOf(modelId: string): string {
  if (modelId === '') throw new LugosConfigError('httpProvider: modelId must not be empty')
  return modelId
}

/** An adapter for HTTP inference endpoints in three wire formats. It has no default URL, model or key. */
export function httpProvider(config: HttpProviderConfig): HttpProvider {
  const { name = 'openai-compatible', maxRetries = 2, maxTokensField = 'max_tokens' } = config
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new LugosConfigError('httpProvider: maxRetries must be a non-negative integer')
  }
  if (name === '') throw new LugosConfigError('httpProvider: name must not be empty')
  if (maxTokensField !== 'max_tokens' && maxTokensField !== 'max_completion_tokens') {
    throw new LugosConfigError(
      "httpProvider: maxTokensField must be 'max_tokens' or 'max_completion_tokens'",
    )
  }
  const timeoutMs = limitOf('timeoutMs', config.timeoutMs)
  const idleTimeoutMs = limitOf('idleTimeoutMs', config.idleTimeoutMs)
  const transport: Transport = {
    ...baseURLOf(config.baseURL),
    credentials: [credentialsOf('httpProvider', config)],
    bodies: [],
    fetch: config.fetch,
    maxRetries,
    sleep: config.sleep ?? abortableSleep,
    random: config.random ?? Math.random,
    ...(timeoutMs !== undefined && { timeoutMs }),
    ...(idleTimeoutMs !== undefined && { idleTimeoutMs }),
  }
  /** The transport of one model: the provider's, with that model's credentials applied last. */
  const scoped = (credentials: CredentialOptions | undefined): Transport =>
    credentials === undefined
      ? transport
      : {
          ...transport,
          credentials: [...transport.credentials, credentialsOf('httpProvider', credentials)],
        }
  /** The transport of one model call's model: its credentials, and the body fields checked. */
  const modelScoped = (options: ModelOptions | undefined, reserved: ReadonlySet<string>) => {
    checkBody('httpProvider', config.body, reserved)
    checkBody('httpProvider', options?.body, reserved)
    const bodies = [config.body, options?.body].filter((body) => body !== undefined)
    return { ...scoped(options), bodies }
  }
  return {
    chat(modelId, options) {
      const id = `${name}:${idOf(modelId)}`
      return chatModel(modelScoped(options, CHAT_RESERVED), id, modelId, maxTokensField)
    },
    responses(modelId, options) {
      const id = `${name}:${idOf(modelId)}`
      const reasoningText = options?.reasoningText ?? false
      if (typeof reasoningText !== 'boolean') {
        throw new LugosConfigError('httpProvider: reasoningText must be a boolean')
      }
      const scope = modelScoped(options, RESPONSES_RESERVED)
      return responsesModel(scope, id, modelId, `open-responses/${name}`, reasoningText)
    },
    messages(modelId, options) {
      const { maxTokens } = options ?? {}
      if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1) {
        throw new LugosConfigError('httpProvider: messages needs maxTokens, a positive integer')
      }
      const id = `${name}:${idOf(modelId)}`
      const scope = modelScoped(options, MESSAGES_RESERVED)
      return messagesModel(scope, id, modelId, `messages/${name}`, maxTokens)
    },
    embedding(modelId, credentials) {
      return embeddingModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId)
    },
    transcription(modelId, credentials) {
      return transcriptionModel(scoped(credentials), `${name}:${idOf(modelId)}`, modelId)
    },
  }
}
