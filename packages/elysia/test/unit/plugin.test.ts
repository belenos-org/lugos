// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The plugin's shell beyond the criteria: a concurrent writer between the checks and the
// writes, a record gone before its answer, the `activities` option and the route prefix.
import type { ApprovalStore } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { framesOf, harness, resolved, textTurn, toolTurn } from '../support/runs.ts'

/** A store double that runs `before` once, just before the first `answer` reaches `inner`. */
function beforeFirstAnswer(before: (inner: ApprovalStore) => Promise<unknown>) {
  return (inner: ApprovalStore): ApprovalStore => {
    let done = false
    return {
      ...inner,
      async answer(requestId, version, update) {
        if (!done) {
          done = true
          await before(inner)
        }
        return inner.answer(requestId, version, update)
      },
    }
  }
}

describe('lugos', () => {
  it('gives 409 when another writer answers differently between the checks and the writes', async () => {
    const h = harness({
      wrap: beforeFirstAnswer(async (inner) => {
        const [pending] = await inner.pendingFor({})
        await inner.answer(pending?.requestId ?? '', 0, { status: 'denied', answeredBy: 'other' })
      }),
    })
    h.next(toolTurn(['publish']))
    const [interrupt] = (await h.newRun('r1')).interrupts
    const response = await h.resume([resolved(interrupt?.id ?? '')])
    expect(response.status).toBe(409)
    expect(h.log.started).toEqual([])
  })

  it('gives 404 when the record is gone by the time its answer is written', async () => {
    let reads = 0
    const h = harness({
      wrap: (inner) => ({
        ...inner,
        get: async (requestId) => (++reads > 1 ? undefined : inner.get(requestId)),
      }),
    })
    h.next(toolTurn(['publish']))
    const [interrupt] = (await h.newRun('r1')).interrupts
    reads = 0
    expect((await h.resume([resolved(interrupt?.id ?? '')])).status).toBe(404)
  })

  it.each([
    ['invalid', 400],
    ['forbidden', 403],
  ] as const)(
    'gives the status of a desk that refuses an answer as %s, with nothing claimed or run',
    async (kind, status) => {
      const h = harness({ wrapDesk: (desk) => ({ ...desk, answer: async () => ({ kind }) }) })
      h.next(toolTurn(['publish']))
      const [interrupt] = (await h.newRun('r1')).interrupts
      expect((await h.resume([resolved(interrupt?.id ?? '')])).status).toBe(status)
      expect(h.records().map((record) => record.status)).toEqual(['pending'])
      expect(h.store.toJSON().runs.map((run) => run.claimed)).toEqual([false])
      expect(h.log.started).toEqual([])
    },
  )

  it('goes on when the desk reads an answered request as expired: it resumes as denied', async () => {
    const h = harness({
      wrapDesk: (desk) => ({
        ...desk,
        answer: async (requestId, input) => {
          const written = await desk.answer(requestId, input)
          return written.kind === 'ok' ? { kind: 'expired', record: written.record } : written
        },
      }),
    })
    h.next(toolTurn(['publish']))
    const [interrupt] = (await h.newRun('r1')).interrupts
    h.next(textTurn('Done.'))
    const { finished } = await framesOf(await h.resume([resolved(interrupt?.id ?? '')]))
    expect(finished).toMatchObject({ outcome: { type: 'success' } })
    expect(h.log.started).toEqual(['publish'])
  })

  it('passes activities to the handler and serves its routes under the prefix', async () => {
    const h = harness({
      prefix: '/ai',
      activities: (event) =>
        event.type === 'tool.result'
          ? { messageId: 'a-1', activityType: 'note', content: { callId: event.result.callId } }
          : undefined,
    })
    h.next(toolTurn(['publish']))
    const [interrupt] = (await h.newRun('r1')).interrupts
    h.next(textTurn('Done.'))
    const { frames } = await framesOf(await h.resume([resolved(interrupt?.id ?? '')]))
    expect(frames).toContainEqual(
      expect.objectContaining({ type: 'ACTIVITY_SNAPSHOT', messageId: 'a-1' }),
    )
    const queue = await h.app.handle(
      new Request('http://lugos.test/ai/approvals', { headers: { 'x-actor': 'editor' } }),
    )
    expect(queue.status).toBe(200)
  })
})
