// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The pure checks of a resume: answers read from entries, the plan of a resume, the requests
// rebuilt from pending records, and ISO 8601 times computed without the ambient clock.
import type { ApprovalRecord } from '@lugos/core'
import { seededRandom } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { answerOf, isoTime, planResume, requestOf } from '../../src/domain/resume.ts'

const entry = (payload: unknown, interruptId = 'q1') =>
  ({ interruptId, status: 'resolved', payload }) as const

const record = (fields: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  requestId: 'q1',
  runId: 'run-1',
  assignees: ['editor'],
  createdAt: 0,
  expiresAt: 10,
  status: 'pending',
  version: 0,
  ...fields,
})

describe('answerOf', () => {
  it.each([
    [
      { interruptId: 'q1', status: 'cancelled' as const },
      { answer: 'denied', reason: 'cancelled' },
    ],
    [entry({ answer: 'approved' }), { answer: 'approved' }],
    [
      entry({ answer: 'approved', input: { a: [1, 'x', null, true] } }),
      { answer: 'approved', input: { a: [1, 'x', null, true] } },
    ],
    [entry({ answer: 'denied' }), { answer: 'denied' }],
    [entry({ answer: 'denied', reason: 'No.' }), { answer: 'denied', reason: 'No.' }],
  ])('reads a valid answer %#', (given, expected) => {
    expect(answerOf(given)).toEqual(expected)
  })

  it.each([
    undefined,
    'approved',
    ['approved'],
    { answer: 'maybe' },
    { answer: 'approved', note: 'extra key' },
    { answer: 'approved', input: () => 1 },
    { answer: 'approved', input: { nested: [undefined] } },
    { answer: 'denied', reason: 42 },
    { answer: 'denied', input: {} },
  ])('refuses the payload %#', (payload) => {
    expect(answerOf(entry(payload))).toBeUndefined()
  })
})

describe('planResume', () => {
  const answered = (fields: Partial<ApprovalRecord>) =>
    record({ status: 'edited', answeredBy: 'editor', editedInput: { a: [1, { b: 2 }] }, ...fields })

  it('refuses an unknown request, a repeated one, two runs and an invalid payload', () => {
    const approve = entry({ answer: 'approved' })
    expect(planResume([approve], [undefined], 'editor')).toEqual({ status: 404 })
    expect(planResume([approve, approve], [record(), record()], 'editor')).toEqual({ status: 400 })
    expect(
      planResume(
        [approve, entry({ answer: 'approved' }, 'q2')],
        [record(), record({ requestId: 'q2', runId: 'run-2' })],
        'editor',
      ),
    ).toEqual({ status: 400 })
    expect(planResume([entry({ answer: 'yes' })], [record()], 'editor')).toEqual({ status: 400 })
  })

  it('gives 400 to an edited input on an unknown-outcome request, and plans the other answers', () => {
    const unknown = record({ outcomeUnknown: { key: 'run-1:1:0' } })
    const edited = entry({ answer: 'approved', input: { text: 'other' } })
    expect(planResume([edited], [unknown], 'editor')).toEqual({ status: 400 })
    for (const payload of [{ answer: 'approved' }, { answer: 'denied', reason: 'No.' }]) {
      expect(planResume([entry(payload)], [unknown], 'editor')).toEqual({
        runId: 'run-1',
        answers: [{ record: unknown, answer: payload }],
      })
    }
  })

  it('plans pending and expired requests, and an answer equal to the recorded one', () => {
    const approve = entry({ answer: 'approved' })
    expect(planResume([approve], [record()], 'editor')).toEqual({
      runId: 'run-1',
      answers: [{ record: record(), answer: { answer: 'approved' } }],
    })
    expect(planResume([approve], [record({ status: 'expired' })], 'editor')).toMatchObject({
      runId: 'run-1',
    })
    const same = entry({ answer: 'approved', input: { a: [1, { b: 2 }] } })
    expect(planResume([same], [answered({})], 'editor')).toMatchObject({ runId: 'run-1' })
    const denied = record({ status: 'denied', answeredBy: 'editor', reason: 'No.' })
    expect(planResume([entry({ answer: 'denied' })], [denied], 'editor')).toMatchObject({
      runId: 'run-1',
    })
  })

  it.each([
    ['another status', entry({ answer: 'approved' }), 'editor'],
    ['another actor', entry({ answer: 'approved', input: { a: [1, { b: 2 }] } }), 'other'],
    ['another array length', entry({ answer: 'approved', input: { a: [1] } }), 'editor'],
    ['an array for an object', entry({ answer: 'approved', input: { a: { 0: 1 } } }), 'editor'],
    [
      'another key count',
      entry({ answer: 'approved', input: { a: [1, { b: 2, c: 3 }] } }),
      'editor',
    ],
    ['another key', entry({ answer: 'approved', input: { a: [1, { c: 2 }] } }), 'editor'],
    ['a scalar for an object', entry({ answer: 'approved', input: { a: [1, 2] } }), 'editor'],
  ])('gives 409 for an answer with %s than the recorded one', (_, given, actor) => {
    expect(planResume([given], [answered({})], actor)).toEqual({ status: 409 })
  })
})

describe('elicitation answers', () => {
  const elicitation = {
    message: 'Which book?',
    requestedSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
  }
  const asked = (fields: Partial<ApprovalRecord> = {}) =>
    record({ elicitation, assignees: ['alice'], ...fields })

  it.each([
    [
      { interruptId: 'q1', status: 'cancelled' as const },
      { answer: 'denied', action: 'cancel' },
    ],
    [
      entry({ action: 'accept', content: { title: 'Dune' } }),
      { answer: 'approved', content: { title: 'Dune' } },
    ],
    [entry({ action: 'decline' }), { answer: 'denied', action: 'decline' }],
    [entry({ action: 'cancel' }), { answer: 'denied', action: 'cancel' }],
  ])('reads an ElicitResult %#', (given, expected) => {
    expect(answerOf(given, elicitation)).toEqual(expected)
  })

  it.each([
    undefined,
    { title: 'Dune' },
    { action: 'accept' },
    { action: 'accept', content: { title: 3 } },
    { action: 'accept', content: { title: 'Dune' }, note: 'extra key' },
    { action: 'accept', content: () => 1 },
    { action: 'decline', reason: 'No.' },
    { action: 'refuse' },
    { answer: 'approved' },
  ])('refuses the elicitation payload %#', (payload) => {
    expect(answerOf(entry(payload), elicitation)).toBeUndefined()
  })

  it('gives 403 to an actor who is not the asker, after the payload checks and before 409', () => {
    const accept = entry({ action: 'accept', content: { title: 'Dune' } })
    expect(planResume([entry({ title: 'Dune' })], [asked()], 'bob')).toEqual({ status: 400 })
    expect(planResume([accept], [asked()], 'bob')).toEqual({ status: 403 })
    const done = asked({ status: 'approved', answeredBy: 'alice', content: { title: 'Dune' } })
    expect(planResume([accept], [done], 'bob')).toEqual({ status: 403 })
    expect(planResume([accept], [asked()], 'alice')).toEqual({
      runId: 'run-1',
      answers: [{ record: asked(), answer: { answer: 'approved', content: { title: 'Dune' } } }],
    })
  })

  it('compares the content and the action with the recorded answer', () => {
    const accepted = asked({
      status: 'approved',
      answeredBy: 'alice',
      action: 'accept',
      content: { title: 'Dune' },
    })
    const declined = asked({
      status: 'denied',
      answeredBy: 'alice',
      action: 'decline',
      reason: 'declined',
    })
    const accept = (title: string) => entry({ action: 'accept', content: { title } })
    expect(planResume([accept('Dune')], [accepted], 'alice')).toMatchObject({ runId: 'run-1' })
    expect(planResume([accept('Emma')], [accepted], 'alice')).toEqual({ status: 409 })
    expect(planResume([entry({ action: 'decline' })], [declined], 'alice')).toMatchObject({
      runId: 'run-1',
    })
    expect(planResume([entry({ action: 'cancel' })], [declined], 'alice')).toEqual({
      status: 409,
    })
  })
})

describe('requestOf', () => {
  it('rebuilds a tool request with its call and effect, and a middleware request without', () => {
    const tool = record({
      callId: 'call-1',
      toolName: 'publish',
      input: { text: 'draft' },
      effect: 'write',
      requestReason: 'publish needs approval',
    })
    expect(requestOf(tool)).toEqual({
      requestId: 'q1',
      reason: 'publish needs approval',
      call: { callId: 'call-1', name: 'publish', input: '{"text":"draft"}' },
      effect: 'write',
    })
    expect(requestOf(record())).toEqual({ requestId: 'q1', reason: '' })
  })

  it('rebuilds an elicitation request with its question', () => {
    const elicitation = { message: 'Which book?', requestedSchema: { type: 'object' } }
    const asked = record({
      callId: 'call-ask',
      toolName: 'ask',
      input: { message: 'Which book?' },
      effect: 'read',
      requestReason: 'ask',
      elicitation,
    })
    expect(requestOf(asked)).toEqual({
      requestId: 'q1',
      reason: 'ask',
      call: { callId: 'call-ask', name: 'ask', input: '{"message":"Which book?"}' },
      effect: 'read',
      elicitation,
    })
  })
})

describe('requestOf, unknown outcomes', () => {
  it('rebuilds an unknown-outcome request with its key', () => {
    const unknown = record({
      callId: 'call-1',
      toolName: 'publish',
      input: { text: 'draft' },
      effect: 'write',
      requestReason: 'publish may have run: its outcome is unknown',
      outcomeUnknown: { key: 'run-1:1:0' },
    })
    expect(requestOf(unknown)).toEqual({
      requestId: 'q1',
      reason: 'publish may have run: its outcome is unknown',
      call: { callId: 'call-1', name: 'publish', input: '{"text":"draft"}' },
      effect: 'write',
      outcomeUnknown: { key: 'run-1:1:0' },
    })
  })
})

describe('isoTime', () => {
  it('writes what toISOString writes, on edge dates and seeded ones from year 0 to 9999', () => {
    const edges = [
      0,
      -1,
      Date.UTC(2000, 1, 29, 23, 59, 59, 999),
      Date.UTC(1900, 2, 1),
      Date.UTC(2100, 1, 28, 12),
      Date.UTC(2200, 0, 1),
      253_402_300_799_999,
      -62_167_219_200_000,
    ]
    const random = seededRandom(6)
    const drawn = Array.from({ length: 500 }, () =>
      random.int(-62_167_219_200_000, 253_402_300_799_999),
    )
    for (const ms of [...edges, ...drawn]) expect(isoTime(ms)).toBe(new Date(ms).toISOString())
  })
})
