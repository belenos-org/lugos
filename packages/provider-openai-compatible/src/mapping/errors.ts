// SPDX-License-Identifier: CECILL-C
// Provider failures as values: HTTP statuses and error envelopes become a ProviderError.

/** Whether a failure with this status is worth retrying. Status 0 means no HTTP response. */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 409 || status === 429 || status >= 500
}

export type ProviderErrorOptions = {
  readonly status: number
  readonly message: string
  readonly code?: string
  readonly cause?: unknown
}

/**
 * A failed exchange with the provider, carried by a stream's `error` part. `status` is the HTTP
 * status, or 0 when no response arrived (a network error). `code` is the provider's own error
 * code or type, when it sent one. `retryable` tells whether the status is one the provider retries.
 */
export class ProviderError extends Error {
  override readonly name: string = 'ProviderError'
  readonly status: number
  readonly code?: string
  readonly retryable: boolean

  constructor(options: ProviderErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause })
    this.status = options.status
    if (options.code !== undefined) this.code = options.code
    this.retryable = isRetryableStatus(options.status)
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/**
 * Reads `{ error: { message, type, code } }` or the legacy `{ object: 'error', message, type,
 * code }`. The code is the provider's string `code`, else its `type`. Returns undefined otherwise.
 */
export function errorFromEnvelope(status: number, value: unknown): ProviderError | undefined {
  if (!isRecord(value)) return undefined
  const envelope = isRecord(value.error)
    ? value.error
    : value.object === 'error'
      ? value
      : undefined
  if (envelope === undefined) return undefined
  const code = text(envelope.code) ?? text(envelope.type)
  const message = text(envelope.message) ?? `HTTP ${status}`
  return new ProviderError(code === undefined ? { status, message } : { status, message, code })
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
