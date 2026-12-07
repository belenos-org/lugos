// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep conversation content sealed in your database with your own keys. `encrypted` wraps a
// managed store: it seals content on the way in and opens it on the way out, while ids, times and
// labels stay clear so that the store can still filter and order. Rotation needs no migration:
// new writes use the current key, older values open by their key id.
import type { JsonValue } from '@lugos/core'
import { type EncryptOptions, encrypted, type KeyRing } from '@lugos/governance'
import { memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore } from '@lugos/testing'
import { describe, expect, it } from 'vitest'

describe('seal stored content with your keys', () => {
  it('given a conversation store wrapped with encrypted and a key ring that rotates, when exchanges are appended before and after the rotation, then they read back in clear, the database holds no content, and a value moved to another conversation is refused', async () => {
    const generate = () =>
      crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const keys = new Map([['2026-1', await generate()]])
    let current = '2026-1'
    const ring: KeyRing = {
      current() {
        const key = keys.get(current)
        if (key === undefined) throw new Error(`no key ${current}`)
        return { id: current, key }
      },
      byId: (id) => keys.get(id),
    }
    const options: EncryptOptions = { keys: ring }

    // `database` stands for your adapter; the application only ever uses `conversations`.
    const database = memoryConversationStore({ clock: fixedClock(0) })
    const conversations = encrypted(database, options)
    await conversations.append('ada/1', {
      runId: 'r1',
      input: 'My card ends 4242.',
      output: 'Noted.',
    })

    // Rotate: the new key seals new writes, the old one still opens old values.
    keys.set('2026-2', await generate())
    current = '2026-2'
    await conversations.append('ada/1', {
      runId: 'r2',
      input: 'Thanks.',
      output: 'You are welcome.',
    })

    expect(await conversations.load('ada/1', { last: 10 })).toEqual([
      { runId: 'r1', input: 'My card ends 4242.', output: 'Noted.' },
      { runId: 'r2', input: 'Thanks.', output: 'You are welcome.' },
    ])
    const stored = await database.load('ada/1', { last: 10 })
    expect(JSON.stringify(stored)).not.toContain('4242')
    expect(stored.map(({ runId }) => runId)).toEqual(['r1', 'r2'])

    // Each sealed value is bound to its place: copied into another conversation, it does not open.
    const [first] = stored
    if (first === undefined) throw new Error('nothing stored')
    await database.append('bob/1', first)
    await expect(conversations.load('bob/1', { last: 1 })).rejects.toMatchObject({
      code: 'store_decrypt_failed',
    })

    // Run and approval stores are wrapped the same way, over inner stores typed to hold sealed
    // values: `memoryRunStore<JsonValue>` here, your run table in production.
    const runs = encrypted(memoryRunStore<JsonValue>({ clock: fixedClock(0) }), options)
    expect(await runs.load('r1')).toBeUndefined()
  })
})
