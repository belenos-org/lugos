// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

/** The base of every error lugos throws. `code` is stable and safe to branch on. */
export class LugosError extends Error {
  override readonly name: string = 'LugosError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** A configuration or programming mistake, thrown by `defineAgent` and by value objects. */
export class LugosConfigError extends LugosError {
  override readonly name: string = 'LugosConfigError'

  constructor(message: string) {
    super('config_invalid', message)
  }
}

/** An error as carried by `run.error`: plain, JSON-safe data. */
export type SerializableError = {
  readonly name: string
  readonly message: string
  readonly code?: string
}

/** Turns anything thrown by an adapter into a `SerializableError`. */
export function toSerializableError(error: unknown): SerializableError {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return code === undefined
    ? { name: error.name, message: error.message }
    : { name: error.name, message: error.message, code }
}
