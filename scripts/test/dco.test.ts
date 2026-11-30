// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-9: every commit carries a Developer Certificate of Origin sign-off.
import { describe, expect, it } from 'vitest'
import { checkSignOff, parseGitLog } from '../lib/dco.ts'

const signed = 'Add a thing\n\nSigned-off-by: Ada Lovelace <ada@example.org>\n'

describe('checkSignOff', () => {
  it('accepts a commit with a Signed-off-by trailer', () => {
    expect(checkSignOff([{ hash: 'aaa', message: signed }])).toEqual([])
  })

  it('names the commit without a sign-off', () => {
    expect(checkSignOff([{ hash: 'bbb', message: 'Add a thing\n' }])).toEqual([
      { hash: 'bbb', reason: 'missing "Signed-off-by: Name <email>"' },
    ])
  })

  it('refuses a sign-off without an email or not on its own line', () => {
    const messages = [
      'Add\n\nSigned-off-by: Ada Lovelace\n',
      'Add\n\nSee Signed-off-by: Ada <ada@example.org>\n',
    ]
    for (const message of messages) {
      expect(checkSignOff([{ hash: 'ccc', message }]), message).toHaveLength(1)
    }
  })
})

describe('parseGitLog', () => {
  it('splits `git log --format=%H%x00%B%x1e` records', () => {
    const output = `aaa\u0000${signed}\u001e\nbbb\u0000Fix\n\u001e\n`
    expect(parseGitLog(output)).toEqual([
      { hash: 'aaa', message: signed },
      { hash: 'bbb', message: 'Fix\n' },
    ])
  })
})
