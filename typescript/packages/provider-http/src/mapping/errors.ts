// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Provider failures as values: HTTP statuses and error envelopes become a ProviderError.
import { LugosError } from '@lugos/core'

/** Whether a failure with this status is worth retrying. Status 0 means no HTTP response. */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 409 || status === 429 || status >= 500
}

/**
 * `credentials_unavailable` when the caller's credentials could not be resolved;
 * `mapping_unsupported` when the wire format cannot carry a part of the request (ADR 0025,
 * section 4); the four codes a wire format signals (ADR 0015, section 5); `provider_error` for
 * any other failure.
 */
export type ProviderErrorCode =
  | 'provider_error'
  | 'credentials_unavailable'
  | 'mapping_unsupported'
  | 'context_overflow'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'overloaded'

export type ProviderErrorOptions = {
  /** Default `provider_error`. */
  readonly code?: ProviderErrorCode
  readonly status: number
  readonly message: string
  readonly providerCode?: string
  readonly cause?: unknown
  /** Overrides the value derived from the code and the status. */
  readonly retryable?: boolean
}

/**
 * A failed exchange with the provider: carried by a stream's `error` part, thrown by `embed` and
 * `transcribe`. `code` is `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded`
 * when the wire format signals it, `credentials_unavailable` when the caller's credentials could
 * not be resolved and `mapping_unsupported` when the wire format cannot carry a part of the
 * request (no request was sent in either case), else `provider_error`. `status` is the HTTP
 * status, or 0 when no response arrived. `providerCode` is the provider's own error code or type,
 * when it sent one. `retryable` tells whether a later attempt may succeed: true for
 * `rate_limited` and `overloaded`, false for the other signalled codes, for credentials and for a
 * mapping, else by status; a response with `x-should-retry: false` is never retryable.
 */
export class ProviderError extends LugosError {
  override readonly name: string = 'ProviderError'
  declare readonly code: ProviderErrorCode
  readonly status: number
  readonly providerCode?: string
  readonly retryable: boolean

  constructor(options: ProviderErrorOptions) {
    const { code = 'provider_error' } = options
    super(code, options.message)
    if (options.cause !== undefined) this.cause = options.cause
    this.status = options.status
    if (options.providerCode !== undefined) this.providerCode = options.providerCode
    this.retryable =
      options.retryable ??
      (code === 'rate_limited' ||
        code === 'overloaded' ||
        (code === 'provider_error' && isRetryableStatus(options.status)))
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/**
 * The code an envelope signals, in this order: a quota or spend limit, a context overflow, a rate
 * limit (or status 429), an overload (or status 529). Its `code`, `type` and `details.error_code`
 * are read apart (ADR 0015, section 5).
 */
export function codeOf(status: number, envelope: Record<string, unknown>): ProviderErrorCode {
  const names = [text(envelope.code), text(envelope.type)]
  const named = (...codes: string[]) => names.some((name) => codes.includes(name ?? ''))
  const details = isRecord(envelope.details) ? envelope.details : {}
  if (
    named('insufficient_quota') ||
    names.some((name) => name?.endsWith('_spend_limit_exceeded')) ||
    details.error_code === 'enforced_spend_limit_reached'
  ) {
    return 'quota_exceeded'
  }
  const message = text(envelope.message) ?? ''
  if (
    named('context_length_exceeded') ||
    (status === 400 && /^prompt is too long/i.test(message))
  ) {
    return 'context_overflow'
  }
  if (status === 429 || named('rate_limit_error', 'rate_limit_exceeded', 'too_many_requests')) {
    return 'rate_limited'
  }
  if (status === 529 || named('overloaded_error', 'server_is_overloaded')) return 'overloaded'
  return 'provider_error'
}

/** The error object of `{ error: { message, type, code } }` or of the legacy `{ object: 'error', … }`. */
function envelopeOf(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined
  return isRecord(value.error) ? value.error : value.object === 'error' ? value : undefined
}

/** The ProviderError of an error object; `retryable` overrides the derived value. */
function fromEnvelope(status: number, envelope: Record<string, unknown>, retryable?: boolean) {
  const providerCode = text(envelope.code) ?? text(envelope.type)
  return new ProviderError({
    code: codeOf(status, envelope),
    status,
    message: text(envelope.message) ?? `HTTP ${status}`,
    ...(providerCode !== undefined && { providerCode }),
    ...(retryable !== undefined && { retryable }),
  })
}

/**
 * Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
 * code }`, coded by `codeOf`. The provider code is its string `code`, else its `type`. Returns
 * undefined otherwise.
 */
export function errorFromEnvelope(status: number, value: unknown): ProviderError | undefined {
  const envelope = envelopeOf(value)
  return envelope && fromEnvelope(status, envelope)
}

/**
 * The ProviderError for a non-2xx response with this body text; a body with no envelope is coded
 * by its status alone. `retryable` overrides the derived value (`x-should-retry: false`).
 */
export function errorFromResponse(
  status: number,
  body: string,
  retryable?: boolean,
): ProviderError {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    value = undefined
  }
  return fromEnvelope(status, envelopeOf(value) ?? {}, retryable)
}
