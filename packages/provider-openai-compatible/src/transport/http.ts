// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// HTTP to the provider: one POST, retried on network errors, 408, 409, 429 and 5xx (ADR 0002, §8).
import { errorFromResponse, ProviderError } from '../mapping/errors.ts'
import { retryDelay } from '../mapping/retry.ts'
import { type CredentialOptions, headersFor } from './credentials.ts'

/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** The resolved provider configuration that every request uses. */
export type Transport = {
  readonly baseURL: string
  /** The provider's credentials, then a model's overrides: later sources win. */
  readonly credentials: readonly CredentialOptions[]
  readonly fetch: Fetch | undefined
  readonly maxRetries: number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly random: () => number
}

/** Waits `ms` milliseconds, or rejects with `signal.reason` as soon as the signal aborts. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

type Attempted = { readonly failure: ProviderError; readonly retryAfter: string | null }

/** A failed post, and whether any request of it was sent (the core charges only those). */
export type Failure = { readonly failure: ProviderError; readonly requestSent: boolean }

async function attempt(
  transport: Transport,
  path: string,
  body: string | FormData,
  headers: Headers,
  signal: AbortSignal,
): Promise<Response | Attempted> {
  const send = transport.fetch ?? globalThis.fetch
  let response: Response
  try {
    response = await send(`${transport.baseURL}${path}`, { method: 'POST', headers, body, signal })
  } catch (cause) {
    signal.throwIfAborted()
    const message = cause instanceof Error ? cause.message : String(cause)
    return { failure: new ProviderError({ status: 0, message, cause }), retryAfter: null }
  }
  if (response.ok) return response
  const text = await response.text().catch(() => '')
  signal.throwIfAborted()
  const retryAfter = response.headers.get('retry-after')
  return { failure: errorFromResponse(response.status, text), retryAfter }
}

/**
 * Posts a JSON string or a multipart form to `baseURL + path`, accepting `accept`. Resolves to
 * the first 2xx response, or to the Failure of the last attempt once retries are exhausted or the
 * failure is not retryable. Credentials that cannot be resolved fail at once, without a request.
 * Rejects with `signal.reason`, unwrapped, when the signal aborts. The credentials and the fetch
 * function are read at every attempt.
 */
export async function post(
  transport: Transport,
  path: string,
  body: string | FormData,
  accept: string,
  signal: AbortSignal,
): Promise<Response | Failure> {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    const headers = await headersFor(transport.credentials, body, accept, signal)
    // Every earlier attempt was sent, so only a failure of the first one leaves nothing sent.
    if (headers instanceof ProviderError) return { failure: headers, requestSent: retries > 0 }
    const outcome = await attempt(transport, path, body, headers, signal)
    if (!('failure' in outcome)) return outcome
    const { failure, retryAfter } = outcome
    if (!failure.retryable || retries >= transport.maxRetries) {
      return { failure, requestSent: true }
    }
    await transport.sleep(retryDelay(retries, retryAfter, transport.random()), signal)
  }
}

/**
 * Posts like `post`, then reads the 2xx body as JSON. Throws the ProviderError of a failure or of
 * a body that is not JSON, and `signal.reason`, unwrapped, when the signal aborts.
 */
export async function postForJson(
  transport: Transport,
  path: string,
  body: string | FormData,
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly value: unknown }> {
  const response = await post(transport, path, body, 'application/json', signal)
  if ('failure' in response) throw response.failure
  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    signal.throwIfAborted()
    const message = cause instanceof Error ? cause.message : String(cause)
    throw new ProviderError({ status: 0, message, cause })
  }
  signal.throwIfAborted()
  try {
    return { status: response.status, value: JSON.parse(text) }
  } catch (cause) {
    throw new ProviderError({ status: response.status, message: 'Invalid JSON response', cause })
  }
}
