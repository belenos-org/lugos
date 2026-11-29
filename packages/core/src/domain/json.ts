// SPDX-License-Identifier: CECILL-C

/** A value that survives `JSON.stringify` and `JSON.parse` unchanged. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** A JSON Schema document, kept as plain data. */
export type JsonSchema = { readonly [key: string]: JsonValue }
