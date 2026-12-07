// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The cipher of the encrypting wrappers (ADR 0017, section 7): AES-256-GCM through WebCrypto, a
// random 96-bit IV per sealed value and the full 128-bit tag, with associated data binding each
// ciphertext to its key id, store kind, tenant, record and field. The only file of the package
// that may reference `crypto`.
import { LugosConfigError, LugosError } from '@lugos/core'
import { type Envelope, envelopeOf } from '../domain/keys.ts'
import type { Scope } from '../domain/stores.ts'
import type { KeyRing } from './keys.ts'

/** Where a sealed value belongs: its store kind, record id and field. */
export type Place = {
  readonly kind: 'run' | 'approval' | 'conversation'
  readonly id: string
  readonly field: string
}

const utf8 = new TextEncoder()

const base64url = (bytes: Uint8Array) => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
const bytesOf = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  )

/** The parameters of one AES-GCM operation: the IV and the associated data of `place`. */
const gcm = (iv: Uint8Array<ArrayBuffer>, kid: string, scope: Scope | undefined, place: Place) => ({
  name: 'AES-GCM',
  iv,
  tagLength: 128,
  additionalData: utf8.encode(
    JSON.stringify([1, kid, place.kind, scope?.tenant ?? null, place.id, place.field]),
  ),
})

/** `key`, when it is an AES-GCM 256-bit key with `usage`; else a configuration error. */
function checked(key: CryptoKey, usage: 'encrypt' | 'decrypt'): CryptoKey {
  const { algorithm } = key
  const length = 'length' in algorithm ? algorithm.length : undefined
  if (algorithm.name !== 'AES-GCM' || length !== 256 || !key.usages.includes(usage)) {
    throw new LugosConfigError(
      `a key that ${usage}s must be an AES-GCM 256-bit key with that usage`,
    )
  }
  return key
}

/** Seals the JSON of `value` with the ring's current key for `scope`, bound to `place`. */
export async function seal(
  value: unknown,
  keys: KeyRing,
  scope: Scope | undefined,
  place: Place,
): Promise<Envelope> {
  const { id, key } = await keys.current(scope)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = utf8.encode(JSON.stringify(value))
  const sealed = await crypto.subtle.encrypt(
    gcm(iv, id, scope, place),
    checked(key, 'encrypt'),
    plaintext,
  )
  return { v: 1, kid: id, iv: base64url(iv), ct: base64url(new Uint8Array(sealed)) }
}

/**
 * The JSON text sealed in `sealed`, an envelope or its JSON text, once authenticated against
 * `place`. Rejects with `store_key_unavailable` when the ring has no key for its id, and with
 * `store_decrypt_failed` for anything that does not open: never a plaintext.
 */
export async function open(
  sealed: unknown,
  keys: KeyRing,
  scope: Scope | undefined,
  place: Place,
): Promise<string> {
  const where = `the sealed ${place.field} of ${place.kind} record ${place.id}`
  const failed = new LugosError('store_decrypt_failed', `${where} failed to open`)
  const envelope = envelopeOf(sealed)
  if (envelope === undefined) throw failed
  const key = await keys.byId(envelope.kid, scope)
  if (key === undefined) {
    throw new LugosError('store_key_unavailable', `no key ${envelope.kid} opens ${where}`)
  }
  const usable = checked(key, 'decrypt')
  try {
    const iv = bytesOf(envelope.iv)
    if (iv.length !== 12) throw failed
    const params = gcm(iv, envelope.kid, scope, place)
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(params, usable, bytesOf(envelope.ct)),
    )
  } catch {
    throw failed
  }
}
