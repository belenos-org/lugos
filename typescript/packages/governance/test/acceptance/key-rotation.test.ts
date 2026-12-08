// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV19 (ADR 0017, section 7): the encrypting wrapper reads the caller's keys at every
// operation, so a key that leaves the ring stops opening its records and opens them again once
// it is back. Test keys are generated at run time.
import { fixedClock, memoryConversationStore } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { encrypted, type KeyRing } from '../../src/index.ts'

const aes = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])

/** A ring over `keys` whose current key the test moves. */
function ring(keys: Map<string, CryptoKey>, first: string) {
  let current = first
  const keyRing: KeyRing = {
    current() {
      const key = keys.get(current)
      if (key === undefined) throw new Error(`no key ${current}`)
      return { id: current, key }
    },
    async byId(id) {
      return keys.get(id)
    },
  }
  return {
    keys: keyRing,
    use(id: string) {
      current = id
    },
  }
}

const kidOf = (value: unknown): unknown => {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
  return typeof parsed === 'object' && parsed !== null && 'kid' in parsed ? parsed.kid : undefined
}

describe('encrypted stores', () => {
  it('given one sealed store whose ring rotates from k1 to k2, when k1 leaves the ring and then comes back, then the record sealed under k1 rejects store_key_unavailable while k1 is gone and opens again once it is back, and the record sealed under k2 opens throughout', async () => {
    const k1 = await aes()
    const held = new Map([
      ['k1', k1],
      ['k2', await aes()],
    ])
    const keyRing = ring(held, 'k1')
    const inner = memoryConversationStore({ clock: fixedClock(0) })
    const store = encrypted(inner, { keys: keyRing.keys })
    const exchange = (runId: string) => ({ runId, input: `in ${runId}`, output: `out ${runId}` })
    await store.append('a', exchange('a/1'))
    keyRing.use('k2')
    await store.append('b', exchange('b/1'))
    const kids = async (id: string) =>
      (await inner.load(id, { last: 1 })).flatMap(({ input, output }) => [input, output].map(kidOf))
    expect([await kids('a'), await kids('b')]).toEqual([
      ['k1', 'k1'],
      ['k2', 'k2'],
    ])
    const read = (id: string) => store.load(id, { last: 1 })
    expect(await read('a')).toEqual([exchange('a/1')])
    expect(await read('b')).toEqual([exchange('b/1')])

    held.delete('k1')
    await expect(read('a')).rejects.toMatchObject({ code: 'store_key_unavailable' })
    expect(await read('b')).toEqual([exchange('b/1')])

    held.set('k1', k1)
    expect(await read('a')).toEqual([exchange('a/1')])
    expect(await read('b')).toEqual([exchange('b/1')])
  })
})
