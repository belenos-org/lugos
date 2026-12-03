// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The envelope a sealed value is stored as (ADR 0017, section 7).

/** A sealed value: the key id in clear, the IV and the ciphertext with its tag in base64url. */
export type Envelope = {
  readonly v: 1
  readonly kid: string
  readonly iv: string
  readonly ct: string
}
