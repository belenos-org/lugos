// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/a2a. Only what this file exports is public; no type of the A2A SDK
// appears in it (ADR 0011, section 6).

export type { A2aCardInfo } from './domain/card.ts'
export type { A2aConnection, A2aOptions, Fetch } from './runtime/connect.ts'
export { connectA2a } from './runtime/connect.ts'
