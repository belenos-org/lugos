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

/** The envelope `sealed` holds, as an object or as its JSON text; undefined for anything else. */
export function envelopeOf(sealed: unknown): Envelope | undefined {
  let value = sealed
  if (typeof sealed === 'string') {
    try {
      value = JSON.parse(sealed)
    } catch {
      return undefined
    }
  }
  if (typeof value !== 'object' || value === null) return undefined
  if (!('v' in value && 'kid' in value && 'iv' in value && 'ct' in value)) return undefined
  const { v, kid, iv, ct } = value
  if (v !== 1 || typeof kid !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') {
    return undefined
  }
  return { v, kid, iv, ct }
}
