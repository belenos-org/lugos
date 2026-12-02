// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Provider failures as values: HTTP statuses and error envelopes become a ProviderError.
import { LugosError } from '@lugos/core'

/** Whether a failure with this status is worth retrying. Status 0 means no HTTP response. */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 409 || status === 429 || status >= 500
}

/** `credentials_unavailable` when the caller's credentials could not be resolved. */
export type ProviderErrorCode = 'provider_error' | 'credentials_unavailable'

export type ProviderErrorOptions = {
  /** Default `provider_error`. */
  readonly code?: ProviderErrorCode
  readonly status: number
  readonly message: string
  readonly providerCode?: string
  readonly cause?: unknown
}

/**
 * A failed exchange with the provider: carried by a stream's `error` part, thrown by `embed` and
 * `transcribe`. `code` is `provider_error`, or `credentials_unavailable` when the caller's
 * credentials could not be resolved, in which case no request was sent. `status` is the HTTP
 * status, or 0 when no response arrived. `providerCode` is the provider's own error code or type,
 * when it sent one. `retryable` tells whether the provider retries such a failure: never for
 * credentials.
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
    this.retryable = code === 'provider_error' && isRetryableStatus(options.status)
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/**
 * Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
 * code }`. The provider code is its string `code`, else its `type`. Returns undefined otherwise.
 */
export function errorFromEnvelope(status: number, value: unknown): ProviderError | undefined {
  if (!isRecord(value)) return undefined
  const envelope = isRecord(value.error)
    ? value.error
    : value.object === 'error'
      ? value
      : undefined
  if (envelope === undefined) return undefined
  const providerCode = text(envelope.code) ?? text(envelope.type)
  const message = text(envelope.message) ?? `HTTP ${status}`
  return new ProviderError(
    providerCode === undefined ? { status, message } : { status, message, providerCode },
  )
}

/** The ProviderError for a non-2xx response with this body text. */
export function errorFromResponse(status: number, body: string): ProviderError {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    value = undefined
  }
  return (
    errorFromEnvelope(status, value) ?? new ProviderError({ status, message: `HTTP ${status}` })
  )
}
