// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Credentials (ADR 0005): resolved at every attempt, merged case-insensitively, raced with abort.
import { isRecord, ProviderError } from '../mapping/errors.ts'

/** A value the caller supplies on demand, synchronously or not. `signal` is the request's. */
export type Resolvable<T> = (options: { readonly signal: AbortSignal }) => T | Promise<T>

/** One source of credentials: the provider's own options, or a model's overrides. */
export type CredentialOptions = {
  /** Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt. */
  readonly apiKey?: Resolvable<string>
  /** Headers sent with every request, static or resolved at every attempt; applied after `apiKey`. */
  readonly headers?: Readonly<Record<string, string>> | Resolvable<Readonly<Record<string, string>>>
}

/** Settles like `value()`, or rejects with `signal.reason` as soon as the signal aborts. */
function raced<T>(value: () => T | Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    new Promise<T>((settle) => settle(value()))
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

async function apply(headers: Headers, source: CredentialOptions, signal: AbortSignal) {
  const { apiKey, headers: extra } = source
  if (apiKey !== undefined) {
    const key: unknown = await raced(() => apiKey({ signal }), signal)
    if (typeof key !== 'string' || key === '') throw new TypeError('apiKey returned no key')
    headers.set('authorization', `Bearer ${key}`)
  }
  if (extra === undefined) return
  const values: unknown =
    typeof extra === 'function' ? await raced(() => extra({ signal }), signal) : extra
  if (!isRecord(values)) throw new TypeError('headers returned no headers')
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string') throw new TypeError('a header value is not a string')
    headers.set(name, value)
  }
}

/**
 * The headers of one attempt: each source in order, a later one winning whatever the case of its
 * names, then `content-type` and `accept`, which stay the adapter's. A failing source gives a
 * `credentials_unavailable` ProviderError whose message holds no header value. Rejects with
 * `signal.reason`, unwrapped, when the signal aborts while a source is being resolved.
 */
export async function headersFor(
  sources: readonly CredentialOptions[],
  body: string | FormData,
  accept: string,
  signal: AbortSignal,
): Promise<Headers | ProviderError> {
  const headers = new Headers()
  try {
    for (const source of sources) await apply(headers, source, signal)
  } catch (cause) {
    signal.throwIfAborted()
    const message = 'The credentials could not be resolved: apiKey or headers failed'
    return new ProviderError({ code: 'credentials_unavailable', status: 0, message, cause })
  }
  // A FormData body sets its own multipart content type, with its boundary.
  if (typeof body === 'string') headers.set('content-type', 'application/json')
  else headers.delete('content-type')
  headers.set('accept', accept)
  return headers
}
