// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Credentials (ADR 0005) and the caller's body fields (ADR 0012, section 4): resolved at every
// attempt, merged in order (headers case-insensitively), raced with abort.
import { LugosConfigError } from '@lugos/core'
import { isRecord, ProviderError } from '../mapping/errors.ts'
import type { JsonObject } from '../mapping/request.ts'

/** A value the caller supplies on demand, synchronously or not. `signal` is the request's. */
export type Resolvable<T> = (options: { readonly signal: AbortSignal }) => T | Promise<T>

/** One source of credentials: the provider's own options, or a model's overrides. */
export type CredentialOptions = {
  /** Returns the key sent as `Authorization: Bearer <key>`, resolved at every attempt. */
  readonly apiKey?: Resolvable<string>
  /** Headers sent with every request, static or resolved at every attempt; applied after `apiKey`. */
  readonly headers?: Readonly<Record<string, string>> | Resolvable<Readonly<Record<string, string>>>
}

/** Fields added to the body of a model call, static or resolved at every attempt. */
export type BodyOption = Readonly<JsonObject> | Resolvable<Readonly<JsonObject>>

/** The options of a model call: credentials, and fields added to its body. */
export type ModelOptions = CredentialOptions & {
  /**
   * Fields added to the body of every model call (chat, Open Responses, Messages), for example
   * `safety_identifier`, `metadata` or `include`; applied after the provider's, shallowly. A
   * field the model sets is reserved and refused.
   */
  readonly body?: BodyOption
}

/** A model call's own body fields, and the fields the caller's body may not set. */
export type ModelBody = { readonly fields: JsonObject; readonly reserved: ReadonlySet<string> }

const unavailable = (cause: unknown) =>
  new ProviderError({
    code: 'credentials_unavailable',
    status: 0,
    message: 'The credentials could not be resolved: apiKey, headers or body failed',
    cause,
  })

const reservedError = (where: string, field: string) =>
  new LugosConfigError(`${where}: body must not set ${field}, which the model sets`)

/**
 * Checks a body option when its model is built: a function is read only at each attempt; an
 * object must not set a reserved field. Throws `LugosConfigError`.
 */
export function checkBody(where: string, body: unknown, reserved: ReadonlySet<string>): void {
  if (body === undefined || typeof body === 'function') return
  if (!isRecord(body)) {
    throw new LugosConfigError(`${where}: body must be an object or a function returning one`)
  }
  const field = reservedIn(body, reserved)
  if (field !== undefined) throw reservedError(where, field)
}

/**
 * The first reserved field `values` sets: a top-level name, or `name.sub` for a nested one. A
 * field holding a nested reservation must be an object: any other value names that reservation.
 */
function reservedIn(values: Record<string, unknown>, reserved: ReadonlySet<string>) {
  for (const [key, value] of Object.entries(values)) {
    if (reserved.has(key)) return key
    const object = isRecord(value) && !Array.isArray(value)
    const nested = [...reserved].filter((path) => path.startsWith(`${key}.`))
    const hit = nested.find((path) => !object || path.slice(key.length + 1) in value)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** The model's fields, then the caller's; an object both set, with a nested reservation, merged. */
function merged(fields: JsonObject, added: Record<string, unknown>, reserved: ReadonlySet<string>) {
  const body: Record<string, unknown> = { ...fields, ...added }
  for (const [key, value] of Object.entries(added)) {
    const nested = [...reserved].some((path) => path.startsWith(`${key}.`))
    if (nested && isRecord(value) && isRecord(fields[key])) body[key] = { ...value, ...fields[key] }
  }
  return body
}

/**
 * The JSON text of one attempt's body: the model's fields, then each source's in order. A
 * failing source gives `credentials_unavailable`; a reserved field, a `LugosConfigError` naming
 * it. Rejects with `signal.reason`, unwrapped, when the signal aborts.
 */
export async function bodyFor(
  sources: readonly BodyOption[],
  body: ModelBody,
  signal: AbortSignal,
): Promise<string | ProviderError | LugosConfigError> {
  const added: Record<string, unknown> = {}
  try {
    for (const source of sources) {
      const values: unknown =
        typeof source === 'function' ? await raced(() => source({ signal }), signal) : source
      if (!isRecord(values)) throw new TypeError('body returned no object')
      Object.assign(added, values)
    }
  } catch (cause) {
    signal.throwIfAborted()
    return unavailable(cause)
  }
  const field = reservedIn(added, body.reserved)
  if (field !== undefined) return reservedError('httpProvider', field)
  return JSON.stringify(merged(body.fields, added, body.reserved))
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
    return unavailable(cause)
  }
  // A FormData body sets its own multipart content type, with its boundary.
  if (typeof body === 'string') headers.set('content-type', 'application/json')
  else headers.delete('content-type')
  headers.set('accept', accept)
  return headers
}
