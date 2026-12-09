// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A sealed value that authenticates but is not JSON (ADR 0021, sections 3 and 6; lugos-59j): a
// writer holding the caller's key sealed text that no JSON parser reads. Opening it fails like any
// value that does not open, store_decrypt_failed, and the failure carries none of the plaintext,
// which a parser's own error would quote. The envelope is sealed here by hand with WebCrypto and
// the associated data of its place. The key is generated at run time.
import { LugosError } from '@lugos/core'
import { fixedClock, memoryConversationStore } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { encrypted, type KeyRing } from '../../src/index.ts'

const PLAINTEXT = 'secret-Ada-plaintext'
const WORDS = ['secret', 'Ada', 'plaintext']

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

/** An envelope of `k1` sealing `text` with `key` at `field` of conversation `c`, no tenant. */
async function sealedByHand(key: CryptoKey, field: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = new TextEncoder().encode(
    JSON.stringify([1, 'k1', 'conversation', null, 'c', field]),
  )
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128, additionalData },
    key,
    new TextEncoder().encode(text),
  )
  return { v: 1, kid: 'k1', iv: base64url(iv), ct: base64url(new Uint8Array(ct)) }
}

describe('a sealed value that is not JSON', () => {
  it('given a conversation exchange whose input, then output, is sealed under the key of the ring at its place from a plaintext that is not JSON, when the conversation is loaded through encrypted, then it rejects store_decrypt_failed with the message the sealed <field> of conversation record c failed to open, with no cause, and nothing it carries holds a word of the plaintext', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const keys: KeyRing = { current: () => ({ id: 'k1', key }), byId: () => key }
    for (const bad of ['input:r1', 'output:r1']) {
      const seal = (field: string, value: string) =>
        sealedByHand(key, field, field === bad ? PLAINTEXT : JSON.stringify(value))
      const inner = memoryConversationStore({ clock: fixedClock(0) })
      await inner.append('c', {
        runId: 'r1',
        input: JSON.stringify(await seal('input:r1', 'hello')),
        output: await seal('output:r1', 'world'),
      })

      const error = await encrypted(inner, { keys })
        .load('c', { last: 1 })
        .then(
          () => undefined,
          (reason: unknown) => reason,
        )
      expect(error, bad).toBeInstanceOf(LugosError)
      if (!(error instanceof LugosError)) continue
      expect(error.code, bad).toBe('store_decrypt_failed')
      expect(error.message).toBe(`the sealed ${bad} of conversation record c failed to open`)
      expect(error.cause, bad).toBeUndefined()
      const carried = Object.getOwnPropertyNames(error).map((name) =>
        String(Object.getOwnPropertyDescriptor(error, name)?.value),
      )
      for (const text of [String(error), ...carried]) {
        for (const word of WORDS) expect(text, `${bad}: ${word}`).not.toContain(word)
      }
    }
  })
})
