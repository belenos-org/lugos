// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: run an idempotent tool again after a transient failure, with the same idempotency key,
// so that the service it calls deduplicates the attempts. Only a tool declared idempotent is
// retried; the delays, and their jitter, are the application's policy.
import { defineAgent, LugosConfigError, toolError } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool, type RetryPolicy, retrying } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

describe('retry an idempotent tool', () => {
  it('FR-RES21: given an idempotent tool whose service is busy once, wrapped by retrying with a policy of two retries, when the model calls it, then the second attempt reaches the model, both attempts carry the same idempotency key, and a tool that is not idempotent is returned unchanged', async () => {
    const keys: string[] = []
    const reserve = defineTool({
      name: 'reserve_book',
      description: 'Reserve a book for a member.',
      input: z.object({ bookId: z.string() }),
      effect: 'external',
      // The reservation service deduplicates by key: a second attempt has no further effect.
      idempotent: true,
      execute: ({ bookId }, ctx) => {
        keys.push(ctx.idempotencyKey)
        if (keys.length === 1) return toolError('tool_failed', 'The reservation service is busy.')
        return { bookId, reserved: true }
      },
    })
    const waits: number[] = []
    const policy: RetryPolicy = {
      maxRetries: 2,
      // An application adds its own jitter here; lugos reads no randomness.
      delayMs: (attempt) => 250 * 2 ** (attempt - 1),
      // Omit sleep to wait on a timer that stops when the run is aborted.
      sleep: async (ms) => {
        waits.push(ms)
      },
    }
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'reserve_book', input: '{"bookId":"b-7"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      [
        { type: 'text-delta', delta: 'Your book is reserved.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ])
    const agent = defineAgent({
      name: 'library',
      model,
      tools: [retrying(reserve, policy)],
      budget: { maxSteps: 3 },
    })

    const results = []
    for await (const event of agent.run('Reserve b-7 for me.')) {
      if (event.type === 'tool.result') results.push(event.result)
    }

    expect(results).toEqual([
      {
        callId: 'call-1',
        name: 'reserve_book',
        kind: 'value',
        output: { bookId: 'b-7', reserved: true },
      },
    ])
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
    expect(waits).toEqual([250])

    // A tool that is not declared idempotent is never retried: retrying returns it unchanged.
    const notify = defineTool({
      name: 'notify_member',
      description: 'Tell a member their book is ready.',
      input: z.object({ memberId: z.string() }),
      effect: 'external',
      execute: ({ memberId }) => `notified ${memberId}`,
    })
    expect(retrying(notify, policy)).toBe(notify)
    // A policy whose maxRetries is not an integer of at least 0 is refused at once.
    expect(() => retrying(reserve, { ...policy, maxRetries: -1 })).toThrow(LugosConfigError)
  })
})
