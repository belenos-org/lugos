// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// HTTP to the provider: one POST, retried on network errors, 408, 409, 429 and 5xx (ADR 0002, §8).
import type { LugosConfigError } from '@lugos/core'
import { errorFromResponse, ProviderError } from '../mapping/errors.ts'
import { retryDelay } from '../mapping/retry.ts'
import {
  type BodyOption,
  bodyFor,
  type CredentialOptions,
  headersFor,
  type ModelBody,
} from './credentials.ts'

/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** The resolved provider configuration that every request uses. */
export type Transport = {
  /** The base URL without its query and trailing slashes; `query` is its query, or `''`. */
  readonly baseURL: string
  readonly query: string
  /** The provider's credentials, then a model's overrides: later sources win. */
  readonly credentials: readonly CredentialOptions[]
  /** The caller's body fields of model calls: the provider's, then a model's. */
  readonly bodies: readonly BodyOption[]
  /** Headers of the adapter's own, set after the caller's: a wire format's version. */
  readonly own?: Readonly<Record<string, string>>
  readonly fetch: Fetch | undefined
  readonly maxRetries: number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly random: () => number
  /** The longest wait for the response headers of an attempt, in ms; none when undefined. */
  readonly timeoutMs?: number
  /** The longest gap between two chunks of a streamed body, in ms; none when undefined. */
  readonly idleTimeoutMs?: number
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

export const TIMED_OUT: unique symbol = Symbol('timed out')

/**
 * Runs `work`, bounded by `ms` measured with the transport's `sleep`; no bound when `ms` is
 * undefined. Resolves to `TIMED_OUT` once the wait ends first, after aborting the signal `work`
 * received, which also follows `signal`. The wait is ended as soon as `work` settles.
 */
export async function within<T>(
  transport: Transport,
  ms: number | undefined,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T | typeof TIMED_OUT> {
  if (ms === undefined) return work(signal)
  const timer = new AbortController()
  const deadline = new AbortController()
  const expired = transport.sleep(ms, timer.signal).then(
    (): typeof TIMED_OUT => TIMED_OUT,
    // A wait ended by its signal never wins the race.
    () => new Promise<never>(() => {}),
  )
  const working = work(AbortSignal.any([signal, deadline.signal]))
  try {
    const outcome = await Promise.race([working, expired])
    if (outcome === TIMED_OUT) {
      working.catch(() => undefined)
      deadline.abort(new Error(`Timed out after ${ms} ms`))
    }
    return outcome
  } finally {
    timer.abort()
  }
}

/** A ProviderError of status 0 for a time limit: retryable, as a network error is. */
export function timedOut(message: string): ProviderError {
  return new ProviderError({ status: 0, message: `Timed out: ${message}` })
}

type Attempted = { readonly failure: ProviderError; readonly retryAfter: string | null }

/** A failed post, and whether any request of it was sent (the core charges only those). */
export type Failure = {
  readonly failure: ProviderError | LugosConfigError
  readonly requestSent: boolean
}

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
    const url = `${transport.baseURL}${path}${transport.query}`
    // No redirect: it would carry the body and the Authorization header to another origin.
    // `manual`, not `error`, which Workers refuse before the 2026-12-22 compatibility date.
    const sent = await within(transport, transport.timeoutMs, signal, (bounded) =>
      send(url, { method: 'POST', headers, body, signal: bounded, redirect: 'manual' }),
    )
    const late = `no response within ${transport.timeoutMs} ms`
    if (sent === TIMED_OUT) return { failure: timedOut(late), retryAfter: null }
    response = sent
  } catch (cause) {
    signal.throwIfAborted()
    const message = cause instanceof Error ? cause.message : String(cause)
    return { failure: new ProviderError({ status: 0, message, cause }), retryAfter: null }
  }
  if (response.ok) return response
  const { status } = response
  // A 3xx, or a browser's opaque redirect (status 0), fails the same at every attempt, whatever
  // its body or headers say: never retried, as in the ports (ADR 0026, section 10).
  if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
    await response.body?.cancel().catch(() => {})
    const message = `Redirect refused: HTTP ${status}`
    return { failure: new ProviderError({ status, message, retryable: false }), retryAfter: null }
  }
  const text = await response.text().catch(() => '')
  signal.throwIfAborted()
  const retryAfter = response.headers.get('retry-after')
  // The header's `false` makes the failure final; its `true` is ignored (ADR 0015, section 5).
  const final = response.headers.get('x-should-retry')?.trim() === 'false' ? false : undefined
  return { failure: errorFromResponse(status, text, final), retryAfter }
}

/**
 * Posts a JSON string, a model call's body or a multipart form to `baseURL + path + query`,
 * accepting `accept`. Resolves to the first 2xx response, or to the Failure of the last attempt
 * once retries are exhausted or the failure is not retryable. Credentials or body fields that
 * cannot be resolved, and a reserved body field, fail at once, without a request. Rejects with
 * `signal.reason`, unwrapped, when the signal aborts. The credentials, the caller's body fields
 * and the fetch function are read at every attempt.
 */
export async function post(
  transport: Transport,
  path: string,
  body: string | FormData | ModelBody,
  accept: string,
  signal: AbortSignal,
): Promise<Response | Failure> {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    const sent =
      typeof body === 'string' || body instanceof FormData
        ? body
        : await bodyFor(transport.bodies, body, signal)
    // Every earlier attempt was sent, so only a failure of the first one leaves nothing sent.
    if (sent instanceof Error) return { failure: sent, requestSent: retries > 0 }
    const headers = await headersFor(transport.credentials, sent, accept, signal)
    if (headers instanceof ProviderError) return { failure: headers, requestSent: retries > 0 }
    for (const [name, value] of Object.entries(transport.own ?? {})) headers.set(name, value)
    const outcome = await attempt(transport, path, sent, headers, signal)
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
