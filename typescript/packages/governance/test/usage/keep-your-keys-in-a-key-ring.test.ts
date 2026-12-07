// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: hold the keys that seal stored content in your own key ring, one key per tenant, read at
// every operation.
import type { Envelope, KeyRing } from '@lugos/governance'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('keep your keys in a key ring', () => {
  it('given one AES-GCM 256-bit key per tenant, when the ring is asked for the current key and a key by id, then it answers from the scope and the key id only', async () => {
    const generate = () =>
      crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const keys = new Map([
      ['A-1', await generate()],
      ['B-1', await generate()],
    ])
    // Choose by tenant or by key id, never by record labels: a record may be read through a view
    // of another subject. Deleting a tenant's key makes its sealed records unreadable.
    const ring: KeyRing = {
      current(scope) {
        const id = `${scope?.tenant ?? 'A'}-1`
        const key = keys.get(id)
        if (key === undefined) throw new Error(`no key for ${id}`)
        return { id, key }
      },
      byId: (id) => keys.get(id),
    }

    expect((await ring.current({ tenant: 'B' })).id).toBe('B-1')
    expect(await ring.byId('A-1', undefined)).toBe(keys.get('A-1'))
    expect(await ring.byId('C-1', { tenant: 'C' })).toBeUndefined()

    // A sealed value is stored as an envelope: the key id in clear, the IV and the ciphertext.
    expectTypeOf<Envelope>().toEqualTypeOf<{
      readonly v: 1
      readonly kid: string
      readonly iv: string
      readonly ct: string
    }>()
  })
})
