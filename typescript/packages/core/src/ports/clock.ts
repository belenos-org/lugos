// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

/** The source of time. `now()` returns milliseconds since the Unix epoch. */
export interface Clock {
  now(): number
}

/** The source of ids: runs, messages and approval requests. */
export interface IdGen {
  next(): string
}
