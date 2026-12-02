// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The shared client helper's own guarantee: a stream the official client rejects fails the
// test, so the acceptance tests that read their streams through it cannot pass on a broken one.
import { describe, expect, it } from 'vitest'
import { runClient } from '../support/client.ts'

const IDS = { threadId: 't1', runId: 'r1' }

describe('the shared client helper', () => {
  it('fails when the official client rejects the stream', async () => {
    const unclosed = [
      { type: 'RUN_STARTED', threadId: 't1', runId: 'r1' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'RUN_FINISHED', threadId: 't1', runId: 'r1' },
    ]
    const broken = async () =>
      new Response(unclosed.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    await expect(runClient(broken, IDS)).rejects.toThrow()
  })
})
