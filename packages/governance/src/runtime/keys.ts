// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The caller's key ring (ADR 0017, section 7). Keys are read at every operation, never cached,
// generated or stored by lugos.
import type { Scope } from '../domain/stores.ts'

/**
 * The caller's keys. `current` gives the AES-GCM 256-bit key that seals, with its id; `byId` the
 * key that opens a value sealed under that id. Both receive the call's scope: choose keys by
 * tenant or by key id, never by record labels.
 */
export type KeyRing = {
  current(
    scope: Scope | undefined,
  ):
    | { readonly id: string; readonly key: CryptoKey }
    | Promise<{ readonly id: string; readonly key: CryptoKey }>
  byId(id: string, scope: Scope | undefined): CryptoKey | undefined | Promise<CryptoKey | undefined>
}
