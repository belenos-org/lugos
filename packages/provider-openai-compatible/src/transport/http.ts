// SPDX-License-Identifier: CECILL-C
// HTTP to the provider: one POST, retried on network errors, 408, 409, 429 and 5xx (ADR 0002, §8).
import { errorFromResponse, ProviderError } from '../mapping/errors.ts'
import { retryDelay } from '../mapping/retry.ts'

/** The shape of `fetch` the provider calls. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** The resolved provider configuration that every request uses. */
export type Transport = {
  readonly baseURL: string
  readonly apiKey: () => string
  readonly fetch: Fetch | undefined
  readonly headers: Readonly<Record<string, string>>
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

type Failure = { readonly failure: ProviderError; readonly retryAfter: string | null }

async function attempt(
  transport: Transport,
  path: string,
  body: string | FormData,
  signal: AbortSignal,
): Promise<Response | Failure> {
  const send = transport.fetch ?? globalThis.fetch
  let response: Response
  try {
    response = await send(`${transport.baseURL}${path}`, {
      method: 'POST',
      headers: {
        // A FormData body sets its own multipart content type, with its boundary.
        ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
        authorization: `Bearer ${transport.apiKey()}`,
        ...transport.headers,
      },
      body,
      signal,
    })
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
 * Posts a JSON string or a multipart form to `baseURL + path`. Resolves to the first 2xx
 * response, or to the ProviderError of the last failure once retries are exhausted or the failure
 * is not retryable. Rejects with `signal.reason`, unwrapped, when the signal aborts. The key and
 * the fetch function are read at every attempt.
 */
export async function post(
  transport: Transport,
  path: string,
  body: string | FormData,
  signal: AbortSignal,
): Promise<Response | ProviderError> {
  for (let retries = 0; ; retries++) {
    signal.throwIfAborted()
    const outcome = await attempt(transport, path, body, signal)
    if (!('failure' in outcome)) return outcome
    const { failure, retryAfter } = outcome
    if (!failure.retryable || retries >= transport.maxRetries) return failure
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
  const response = await post(transport, path, body, signal)
  if (response instanceof ProviderError) throw response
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
